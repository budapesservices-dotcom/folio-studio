import type { EditorAction } from './editorReducer';
import type {
  AnimationClip,
  AnimationStateMachine,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
} from '../core/document/types';
import type { DocumentAddress } from '../core/document/ast';
import { isAutoLayoutContainerNode } from '../core/document/layers';
import { applyAutoLayoutToNodes } from '../engines/layout/autoLayout';
import { normalizeChildForFlex, normalizeChildForGrid } from '../engines/layout/childNormalization';
import { computeInvertedSelectionIds, computeSimilarSelectionIds } from '../core/document/selectionQueries';
import {
  validateAnimationCreateClipPayload,
  validateAnimationDeleteClipPayload,
  validateAnimationUpdateClipPayload,
  validateAnimationUpdateCustomEasingsPayload,
  validateAppCreatePayload,
  validateAppRenamePayload,
  validateAppSetActivePayload,
  validateAssetUpsertPayload,
  validateCodeUpdateModulesPayload,
  validateComponentCreatePayload,
  validateComponentDeletePayload,
  validateComponentRenamePayload,
  validateComponentSetScopePayload,
  validateComponentSyncDocumentPayload,
  validateComponentUpdateContractPayload,
  validateDocumentSetBackgroundPayload,
  validateDocumentSetSizePayload,
  validateEmptyCommandPayload,
  validateLayerClippingMaskPayload,
  validateLayerGroupPayload,
  validateLayerMoveManyPayload,
  validateLayerMovePayload,
  validateLayerUngroupPayload,
  validateLogicCreateGraphPayload,
  validateLogicDeleteGraphPayload,
  validateLogicUpdateGraphPayload,
  validateNodeCreatePayload,
  validateNodeDeletePayload,
  validateNodeEditPayload,
  validateNodeRenamePayload,
  validateNodeReplaceManyPayload,
  validateNodeReplacePayload,
  validateNodeSetCanvasStatePayload,
  validateNodeSetPropertiesPayload,
  validateNodeSplitPayload,
  validateNodeTransformPayload,
  validateNodeUpdateManyPayload,
  validatePageCreatePayload,
  validatePageSetActivePayload,
  validateProjectRenamePayload,
  validateProjectReplacePayload,
  validatePrototypeScopeUpdatePayload,
  validateRigCreatePayload,
  validateRigDeletePayload,
  validateRigUpdatePayload,
  validateSelectionSelectSimilarPayload,
  validateSelectionSetPayload,
  validateStateMachineCreatePayload,
  validateStateMachineDeletePayload,
  validateStateMachineUpdatePayload,
  validateTokensUpdatePayload,
  type ValidationOutcome,
} from '../core/commands/validation';
import type {
  ExtendedNativeCommand,
  NativeCommand,
  NativeCommandPayload,
  NativePermission,
  Phase2NativeCommand,
} from '../core/commands/types';

export interface NativeCommandAdapterContext {
  document?: FolioDocument;
  /** Resolved from the addressed document in payload order when applicable. */
  resolvedNodes: readonly DesignNode[];
  /** Current selected node IDs in the editor state (used by selection.invert / selection.select-similar). */
  selectedNodeIds?: readonly string[];
  /** Project tokens used when solving newly-created children inside Stack/Grid containers. */
  designTokens?: DesignTokenCollection;
  /** Live canonical component master document reference verified by CAS before reducer execution. */
  liveComponentMasterDocument?: FolioDocument;
  /** CAS snapshot for Component-owned animation and State Machine resources. */
  componentResourceSnapshot?: Readonly<{
    componentId: string;
    updatedAt: string;
    animations: readonly AnimationClip[];
    stateMachines: readonly AnimationStateMachine[];
  }>;
}

export interface NativeCommandDefinition {
  type: NativeCommand['type'];
  commandVersion: 1;
  allowedTargets: readonly ('project' | 'document' | 'node')[];
  requiredPermission: NativePermission;
  /** False for non-project-mutating state commands such as selection.set and history.commit-edit. */
  mutatesProject?: boolean;
  /** True for project.replace where the project ID itself may transition. */
  allowsProjectIdChange?: boolean;
  /** True when the command resets undo/redo stacks (page.create, page.set-active, project.replace). */
  resetsHistory?: boolean;
  validatePayload(value: unknown): ValidationOutcome<NativeCommandPayload>;
  toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[];
}

function getCommandDocumentAddress(command: NativeCommand): DocumentAddress | undefined {
  if (command.target.kind === 'document') return command.target.address;
  if (command.target.kind === 'node') return command.target.ref.document;
  return undefined;
}

function withCommandDocumentAddress<T extends EditorAction>(action: T, command: NativeCommand): T {
  const targetAddress = getCommandDocumentAddress(command);
  return targetAddress ? ({ ...action, targetAddress } as T) : action;
}

function createComponentResourceSyncAction(
  command: NativeCommand,
  context: NativeCommandAdapterContext,
  updates: {
    animations?: readonly AnimationClip[];
    stateMachines?: readonly AnimationStateMachine[];
  },
): Extract<EditorAction, { type: 'sync-component-document' }> | null {
  const address = getCommandDocumentAddress(command);
  const snapshot = context.componentResourceSnapshot;
  const document = context.liveComponentMasterDocument;
  if (
    !address ||
    address.owner.kind !== 'component' ||
    !snapshot ||
    snapshot.componentId !== address.owner.id ||
    !document ||
    document.id !== address.documentId
  ) {
    return null;
  }

  return withCommandDocumentAddress({
    type: 'sync-component-document',
    componentId: address.owner.id,
    document,
    expectedMasterDocument: document,
    expectedUpdatedAt: snapshot.updatedAt,
    updatedAt: command.issuedAt,
    ...(updates.animations !== undefined ? { animations: [...updates.animations] } : {}),
    ...(updates.stateMachines !== undefined ? { stateMachines: [...updates.stateMachines] } : {}),
  }, command) as Extract<EditorAction, { type: 'sync-component-document' }>;
}

/**
 * Static Phase 2 compatibility registry (14 commands). Preserved as an immutable
 * closed contract for Phase 2 compatibility tests and callers.
 */
export const NATIVE_COMMAND_REGISTRY = Object.freeze({
  'project.rename': Object.freeze({
    type: 'project.rename' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'project.rename',
    validatePayload: validateProjectRenamePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'project.rename') return [];
      return [{ type: 'rename-project', name: command.payload.name }];
    },
  }),
  'node.create': Object.freeze({
    type: 'node.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.create',
    validatePayload: validateNodeCreatePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'node.create') return [];
      const existingNodes = context.document?.nodes ?? [];
      const createdNodes = command.payload.nodes;
      const nodeById = new Map<string, DesignNode>([
        ...existingNodes.map((node) => [node.id, node] as const),
        ...createdNodes.map((node) => [node.id, node] as const),
      ]);
      let hasNewFlowChild = false;
      const normalizedCreatedNodes = createdNodes.map((node) => {
        const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
        if (!isAutoLayoutContainerNode(parent)) return node;
        hasNewFlowChild = true;
        if (parent.layout.mode === 'flex') {
          return normalizeChildForFlex(node, { fromDifferentParent: true, previousParentMode: 'none' });
        }
        return normalizeChildForGrid(node, { fromDifferentParent: true, previousParentMode: 'none' });
      });

      if (!hasNewFlowChild || existingNodes.length + normalizedCreatedNodes.length === 0) {
        return [withCommandDocumentAddress({ type: 'add-nodes', nodes: normalizedCreatedNodes }, command)];
      }

      // Creation and reparenting must converge on the same canonical Stack/Grid slot.
      // Solve the complete document so nested parent containers are positioned before
      // their newly-created descendants, then commit geometry for the new nodes only.
      const solvedNodes = applyAutoLayoutToNodes(
        [...existingNodes, ...normalizedCreatedNodes],
        undefined,
        context.designTokens,
      );
      const solvedById = new Map(solvedNodes.map((node) => [node.id, node]));
      return [withCommandDocumentAddress({
        type: 'add-nodes',
        nodes: normalizedCreatedNodes.map((node) => solvedById.get(node.id) ?? node),
      }, command)];
    },
  }),
  'node.replace': Object.freeze({
    type: 'node.replace' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['node'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeReplacePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.replace') return [];
      return [withCommandDocumentAddress({
        type: 'replace-node',
        node: command.payload.node,
        ...(command.payload.coalesceKey ? { coalesceKey: command.payload.coalesceKey } : {}),
      }, command)];
    },
  }),
  'node.transform': Object.freeze({
    type: 'node.transform' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.transform',
    validatePayload: validateNodeTransformPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'node.transform') return [];
      const nodes = context.resolvedNodes.map((node, index) => ({
        ...node,
        ...command.payload.nodes[index].transform,
      }));
      return [withCommandDocumentAddress({
        type: 'transform-nodes',
        nodes,
        ...(command.payload.coalesceKey ? { coalesceKey: command.payload.coalesceKey } : {}),
      }, command)];
    },
  }),
  'node.set-properties': Object.freeze({
    type: 'node.set-properties' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeSetPropertiesPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.set-properties') return [];
      const requested = command.payload.properties;
      const properties: Extract<EditorAction, { type: 'set-nodes-properties' }>['properties'] = {};
      if (requested.visible !== undefined) properties.visible = requested.visible;
      if (requested.locked !== undefined) properties.locked = requested.locked;
      if ('layerColor' in requested) properties.layerColor = requested.layerColor ?? undefined;
      if (requested.overlay !== undefined) properties.overlay = requested.overlay;
      return [withCommandDocumentAddress({
        type: 'set-nodes-properties',
        nodeIds: command.payload.nodes.map((ref) => ref.nodeId),
        properties,
      }, command)];
    },
  }),
  'node.rename': Object.freeze({
    type: 'node.rename' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeRenamePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.rename') return [];
      return [withCommandDocumentAddress({
        type: 'rename-nodes',
        updates: command.payload.updates.map((entry) => ({ nodeId: entry.ref.nodeId, name: entry.name })),
      }, command)];
    },
  }),
  'node.delete': Object.freeze({
    type: 'node.delete' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.delete',
    validatePayload: validateNodeDeletePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.delete') return [];
      return [withCommandDocumentAddress({ type: 'delete-nodes', nodeIds: command.payload.nodes.map((ref) => ref.nodeId) }, command)];
    },
  }),
  'node.set-canvas-state': Object.freeze({
    type: 'node.set-canvas-state' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeSetCanvasStatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.set-canvas-state') return [];
      return [withCommandDocumentAddress({
        type: 'set-nodes-canvas-state',
        nodeIds: command.payload.nodes.map((ref) => ref.nodeId),
        onCanvas: command.payload.onCanvas,
      }, command)];
    },
  }),
  'layer.move': Object.freeze({
    type: 'layer.move' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerMovePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.move') return [];
      return [withCommandDocumentAddress({
        type: 'move-layer',
        nodeId: command.payload.node.nodeId,
        targetId: command.payload.target.nodeId,
        position: command.payload.position,
      }, command)];
    },
  }),
  'layer.move-many': Object.freeze({
    type: 'layer.move-many' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerMoveManyPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.move-many') return [];
      return [withCommandDocumentAddress({
        type: 'move-layers',
        nodeIds: command.payload.nodes.map((ref) => ref.nodeId),
        targetId: command.payload.target.nodeId,
        position: command.payload.position,
      }, command)];
    },
  }),
  'layer.group': Object.freeze({
    type: 'layer.group' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerGroupPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.group') return [];
      return [withCommandDocumentAddress({ type: 'group-layers', nodeIds: command.payload.nodes.map((ref) => ref.nodeId) }, command)];
    },
  }),
  'layer.ungroup': Object.freeze({
    type: 'layer.ungroup' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerUngroupPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.ungroup') return [];
      return [withCommandDocumentAddress({ type: 'ungroup-layers', nodeIds: command.payload.nodes.map((ref) => ref.nodeId) }, command)];
    },
  }),
  'layer.create-clipping-mask': Object.freeze({
    type: 'layer.create-clipping-mask' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerClippingMaskPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.create-clipping-mask') return [];
      return [withCommandDocumentAddress({ type: 'mask-layer', nodeId: command.payload.node.nodeId }, command)];
    },
  }),
  'layer.remove-clipping-mask': Object.freeze({
    type: 'layer.remove-clipping-mask' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.reorder',
    validatePayload: validateLayerClippingMaskPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'layer.remove-clipping-mask') return [];
      return [withCommandDocumentAddress({ type: 'unmask-layer', nodeId: command.payload.node.nodeId }, command)];
    },
  }),
} satisfies Record<Phase2NativeCommand['type'], NativeCommandDefinition>);

/**
 * Extended P1.1 static registry covering Page, Project, Component, Multi-Node,
 * Coalesced Inspector Editing, Selection, and Undo/Redo History commands.
 */
export const EXTENDED_NATIVE_COMMAND_REGISTRY = Object.freeze({
  'project.replace': Object.freeze({
    type: 'project.replace' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'project.replace',
    allowsProjectIdChange: true,
    resetsHistory: true,
    validatePayload: validateProjectReplacePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'project.replace') return [];
      return [{ type: 'replace-project', project: command.payload.project }];
    },
  }),
  'page.create': Object.freeze({
    type: 'page.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'page.create',
    validatePayload: validatePageCreatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'page.create') return [];
      return [{ type: 'add-page', page: command.payload.page }];
    },
  }),
  'page.set-active': Object.freeze({
    type: 'page.set-active' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'page.switch',
    resetsHistory: true,
    validatePayload: validatePageSetActivePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'page.set-active') return [];
      return [{ type: 'set-active-page', pageId: command.payload.pageId }];
    },
  }),
  'app.create': Object.freeze({
    type: 'app.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'page.create',
    resetsHistory: true,
    validatePayload: validateAppCreatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'app.create') return [];
      return [{ type: 'create-app', application: command.payload.application, homePage: command.payload.homePage }];
    },
  }),
  'app.set-active': Object.freeze({
    type: 'app.set-active' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'page.switch',
    resetsHistory: true,
    validatePayload: validateAppSetActivePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'app.set-active') return [];
      return [{ type: 'set-active-app', applicationId: command.payload.applicationId }];
    },
  }),
  'app.rename': Object.freeze({
    type: 'app.rename' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'project.rename',
    validatePayload: validateAppRenamePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'app.rename') return [];
      return [{ type: 'rename-app', applicationId: command.payload.applicationId, name: command.payload.name }];
    },
  }),
  'document.set-background': Object.freeze({
    type: 'document.set-background' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateDocumentSetBackgroundPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'document.set-background') return [];
      return [withCommandDocumentAddress({ type: 'set-document-background', background: command.payload.background }, command)];
    },
  }),
  'document.set-size': Object.freeze({
    type: 'document.set-size' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateDocumentSetSizePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'document.set-size') return [];
      return [withCommandDocumentAddress({
        type: 'set-document-size',
        width: command.payload.width,
        height: command.payload.height,
        ...(command.payload.heightMode !== undefined ? { heightMode: command.payload.heightMode } : {}),
        ...(command.payload.minHeight !== undefined ? { minHeight: command.payload.minHeight } : {}),
        ...(command.payload.coalesceKey !== undefined ? { coalesceKey: command.payload.coalesceKey } : {}),
      }, command)];
    },
  }),
  'component.create': Object.freeze({
    type: 'component.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.create',
    validatePayload: validateComponentCreatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'component.create') return [];
      return [{ type: 'add-component', component: command.payload.component }];
    },
  }),
  'component.sync-document': Object.freeze({
    type: 'component.sync-document' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.update',
    validatePayload: validateComponentSyncDocumentPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'component.sync-document' || !context.liveComponentMasterDocument) return [];
      return [{
        type: 'sync-component-document',
        componentId: command.payload.componentId,
        document: command.payload.document,
        ...(command.payload.animations !== undefined ? { animations: command.payload.animations } : {}),
        ...(command.payload.stateMachines !== undefined ? { stateMachines: command.payload.stateMachines } : {}),
        updatedAt: command.payload.updatedAt,
        expectedUpdatedAt: command.payload.expectedUpdatedAt,
        expectedMasterDocument: context.liveComponentMasterDocument,
      }];
    },
  }),
  'component.rename': Object.freeze({
    type: 'component.rename' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.update',
    validatePayload: validateComponentRenamePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'component.rename' || !context.liveComponentMasterDocument) return [];
      return [{
        type: 'rename-component',
        componentId: command.payload.componentId,
        name: command.payload.name,
        expectedUpdatedAt: command.payload.expectedUpdatedAt,
        expectedMasterDocument: context.liveComponentMasterDocument,
      }];
    },
  }),
  'component.delete': Object.freeze({
    type: 'component.delete' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.delete',
    validatePayload: validateComponentDeletePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'component.delete' || !context.liveComponentMasterDocument) return [];
      return [{
        type: 'delete-component',
        componentId: command.payload.componentId,
        expectedUpdatedAt: command.payload.expectedUpdatedAt,
        expectedMasterDocument: context.liveComponentMasterDocument,
      }];
    },
  }),
  'component.update-contract': Object.freeze({
    type: 'component.update-contract' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.update',
    validatePayload: validateComponentUpdateContractPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'component.update-contract' || !context.liveComponentMasterDocument) return [];
      return [{
        type: 'update-component-contract',
        componentId: command.payload.componentId,
        ...(command.payload.variants !== undefined ? { variants: command.payload.variants } : {}),
        ...(command.payload.slots !== undefined ? { slots: command.payload.slots } : {}),
        ...(command.payload.nodeLogicEnabled !== undefined ? { nodeLogicEnabled: command.payload.nodeLogicEnabled } : {}),
        expectedUpdatedAt: command.payload.expectedUpdatedAt,
        expectedMasterDocument: context.liveComponentMasterDocument,
      }];
    },
  }),
  'component.set-scope': Object.freeze({
    type: 'component.set-scope' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'component.update',
    validatePayload: validateComponentSetScopePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'component.set-scope') return [];
      return [{
        type: 'set-component-scope',
        componentId: command.payload.componentId,
        scope: command.payload.scope,
        ...(command.payload.applicationId !== undefined ? { applicationId: command.payload.applicationId } : {}),
      }];
    },
  }),
  'tokens.update': Object.freeze({
    type: 'tokens.update' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'tokens.update',
    validatePayload: validateTokensUpdatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'tokens.update') return [];
      return [{
        type: 'update-design-tokens',
        designTokens: command.payload.designTokens,
        ...(command.payload.unbindTokenIds !== undefined ? { unbindTokenIds: [...command.payload.unbindTokenIds] } : {}),
      }];
    },
  }),
  'code.update-modules': Object.freeze({
    type: 'code.update-modules' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'code.update',
    validatePayload: validateCodeUpdateModulesPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'code.update-modules') return [];
      return [{
        type: 'update-code-modules',
        codeModules: [...command.payload.codeModules],
        ...(command.payload.coalesceKey !== undefined ? { coalesceKey: command.payload.coalesceKey } : {}),
      }];
    },
  }),
  'logic.create-graph': Object.freeze({
    type: 'logic.create-graph' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'logic.update',
    validatePayload: validateLogicCreateGraphPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'logic.create-graph') return [];
      return [{
        type: 'create-logic-graph',
        graph: command.payload.graph,
      }];
    },
  }),
  'logic.update-graph': Object.freeze({
    type: 'logic.update-graph' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'logic.update',
    validatePayload: validateLogicUpdateGraphPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'logic.update-graph') return [];
      return [{
        type: 'update-logic-graph',
        graph: command.payload.graph,
      }];
    },
  }),
  'logic.delete-graph': Object.freeze({
    type: 'logic.delete-graph' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'logic.update',
    validatePayload: validateLogicDeleteGraphPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'logic.delete-graph') return [];
      return [{
        type: 'delete-logic-graph',
        graphId: command.payload.graphId,
      }];
    },
  }),
  'animation.create-clip': Object.freeze({
    type: 'animation.create-clip' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateAnimationCreateClipPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'animation.create-clip') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || resources.animations.some((clip) => clip.id === command.payload.clip.id)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          animations: [...resources.animations, command.payload.clip],
        });
        return action ? [action] : [];
      }
      return [{ type: 'create-animation-clip', clip: command.payload.clip }];
    },
  }),
  'animation.update-clip': Object.freeze({
    type: 'animation.update-clip' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateAnimationUpdateClipPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'animation.update-clip') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || !resources.animations.some((clip) => clip.id === command.payload.clip.id)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          animations: resources.animations.map((clip) => clip.id === command.payload.clip.id ? command.payload.clip : clip),
        });
        return action ? [action] : [];
      }
      return [{
        type: 'update-animation-clip',
        clip: command.payload.clip,
        ...(command.payload.coalesceKey !== undefined ? { coalesceKey: command.payload.coalesceKey } : {}),
      }];
    },
  }),
  'animation.delete-clip': Object.freeze({
    type: 'animation.delete-clip' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateAnimationDeleteClipPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'animation.delete-clip') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || !resources.animations.some((clip) => clip.id === command.payload.clipId)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          animations: resources.animations.filter((clip) => clip.id !== command.payload.clipId),
        });
        return action ? [action] : [];
      }
      return [{ type: 'delete-animation-clip', clipId: command.payload.clipId }];
    },
  }),
  'animation.update-custom-easings': Object.freeze({
    type: 'animation.update-custom-easings' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateAnimationUpdateCustomEasingsPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'animation.update-custom-easings') return [];
      return [{
        type: 'update-custom-easings',
        customEasings: [...command.payload.customEasings],
      }];
    },
  }),
  'state-machine.create': Object.freeze({
    type: 'state-machine.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateStateMachineCreatePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'state-machine.create') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || resources.stateMachines.some((machine) => machine.id === command.payload.stateMachine.id)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          stateMachines: [...resources.stateMachines, command.payload.stateMachine],
        });
        return action ? [action] : [];
      }
      return [{ type: 'create-state-machine', stateMachine: command.payload.stateMachine }];
    },
  }),
  'state-machine.update': Object.freeze({
    type: 'state-machine.update' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateStateMachineUpdatePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'state-machine.update') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || !resources.stateMachines.some((machine) => machine.id === command.payload.stateMachine.id)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          stateMachines: resources.stateMachines.map((machine) => machine.id === command.payload.stateMachine.id ? command.payload.stateMachine : machine),
        });
        return action ? [action] : [];
      }
      return [{
        type: 'update-state-machine',
        stateMachine: command.payload.stateMachine,
        ...(command.payload.coalesceKey !== undefined ? { coalesceKey: command.payload.coalesceKey } : {}),
      }];
    },
  }),
  'state-machine.delete': Object.freeze({
    type: 'state-machine.delete' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project', 'document'] as const),
    requiredPermission: 'animation.update',
    validatePayload: validateStateMachineDeletePayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'state-machine.delete') return [];
      const address = getCommandDocumentAddress(command);
      if (address?.owner.kind === 'component') {
        const resources = context.componentResourceSnapshot;
        if (!resources || !resources.stateMachines.some((machine) => machine.id === command.payload.stateMachineId)) return [];
        const action = createComponentResourceSyncAction(command, context, {
          stateMachines: resources.stateMachines.filter((machine) => machine.id !== command.payload.stateMachineId),
        });
        return action ? [action] : [];
      }
      return [{ type: 'delete-state-machine', stateMachineId: command.payload.stateMachineId }];
    },
  }),
  'rig.create': Object.freeze({
    type: 'rig.create' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'rig.update',
    validatePayload: validateRigCreatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'rig.create' || command.target.kind !== 'document') return [];
      return [{
        type: 'create-rig',
        address: command.target.address,
        rig: command.payload.rig,
      }];
    },
  }),
  'rig.update': Object.freeze({
    type: 'rig.update' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'rig.update',
    validatePayload: validateRigUpdatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'rig.update' || command.target.kind !== 'document') return [];
      return [{
        type: 'update-rig',
        address: command.target.address,
        rig: command.payload.rig,
        ...(command.payload.coalesceKey !== undefined ? { coalesceKey: command.payload.coalesceKey } : {}),
      }];
    },
  }),
  'rig.delete': Object.freeze({
    type: 'rig.delete' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'rig.update',
    validatePayload: validateRigDeletePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'rig.delete' || command.target.kind !== 'document') return [];
      return [{
        type: 'delete-rig',
        address: command.target.address,
        rigId: command.payload.rigId,
      }];
    },
  }),
  'prototype.scope.update': Object.freeze({
    type: 'prototype.scope.update' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'prototype.update',
    validatePayload: validatePrototypeScopeUpdatePayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'prototype.scope.update') return [];
      return [{ type: 'update-prototype-scope', scopeId: command.payload.scopeId,
        scopeKind: command.payload.scopeKind, ownerId: command.payload.ownerId, mutation: command.payload.mutation }];
    },
  }),
  'asset.upsert': Object.freeze({
    type: 'asset.upsert' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'asset.update',
    validatePayload: validateAssetUpsertPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'asset.upsert') return [];
      return [{
        type: 'upsert-asset',
        asset: command.payload.asset,
      }];
    },
  }),
  'node.replace-many': Object.freeze({
    type: 'node.replace-many' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeReplaceManyPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.replace-many') return [];
      return [withCommandDocumentAddress({
        type: 'replace-nodes',
        removeIds: [...command.payload.removeIds],
        insertNodes: [...command.payload.insertNodes],
        ...(command.payload.selectIds !== undefined ? { selectIds: [...command.payload.selectIds] } : {}),
        ...(command.payload.coalesceKey ? { coalesceKey: command.payload.coalesceKey } : {}),
      }, command)];
    },
  }),
  'node.split': Object.freeze({
    type: 'node.split' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeSplitPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.split') return [];
      return [withCommandDocumentAddress({
        type: 'replace-node-with-nodes',
        nodeId: command.payload.nodeId,
        nodes: [...command.payload.nodes],
      }, command)];
    },
  }),
  'node.update-many': Object.freeze({
    type: 'node.update-many' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeUpdateManyPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.update-many') return [];
      return [withCommandDocumentAddress({
        type: 'transform-nodes',
        nodes: [...command.payload.nodes],
        ...(command.payload.coalesceKey ? { coalesceKey: command.payload.coalesceKey } : {}),
      }, command)];
    },
  }),
  'node.edit': Object.freeze({
    type: 'node.edit' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'node.update',
    validatePayload: validateNodeEditPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'node.edit') return [];
      return [withCommandDocumentAddress({
        type: 'edit-node',
        node: command.payload.node,
        coalesceKey: command.payload.coalesceKey,
      }, command)];
    },
  }),
  'selection.set': Object.freeze({
    type: 'selection.set' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'selection.update',
    mutatesProject: false,
    validatePayload: validateSelectionSetPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'selection.set') return [];
      return [{ type: 'select-nodes', nodeIds: [...command.payload.nodeIds] }];
    },
  }),
  'selection.deselect': Object.freeze({
    type: 'selection.deselect' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'selection.update',
    mutatesProject: false,
    validatePayload: validateEmptyCommandPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'selection.deselect') return [];
      return [{ type: 'select-nodes', nodeIds: [] }];
    },
  }),
  'selection.invert': Object.freeze({
    type: 'selection.invert' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'selection.update',
    mutatesProject: false,
    validatePayload: validateEmptyCommandPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'selection.invert' || !context.document) return [];
      const nextIds = computeInvertedSelectionIds(context.document.nodes, context.selectedNodeIds ?? []);
      return [{ type: 'select-nodes', nodeIds: nextIds }];
    },
  }),
  'selection.select-similar': Object.freeze({
    type: 'selection.select-similar' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['document'] as const),
    requiredPermission: 'selection.update',
    mutatesProject: false,
    validatePayload: validateSelectionSelectSimilarPayload,
    toEditorActions(command: NativeCommand, context: NativeCommandAdapterContext): readonly EditorAction[] {
      if (command.type !== 'selection.select-similar' || !context.document) return [];
      const nextIds = computeSimilarSelectionIds(
        context.document.nodes,
        context.selectedNodeIds ?? [],
        command.payload.criterion,
      );
      return [{ type: 'select-nodes', nodeIds: nextIds }];
    },
  }),
  'history.commit-edit': Object.freeze({
    type: 'history.commit-edit' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'history.execute',
    mutatesProject: false,
    validatePayload: validateEmptyCommandPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'history.commit-edit') return [];
      return [{ type: 'commit-edit' }];
    },
  }),
  'history.undo': Object.freeze({
    type: 'history.undo' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'history.execute',
    validatePayload: validateEmptyCommandPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'history.undo') return [];
      return [{ type: 'undo' }];
    },
  }),
  'history.redo': Object.freeze({
    type: 'history.redo' as const,
    commandVersion: 1 as const,
    allowedTargets: Object.freeze(['project'] as const),
    requiredPermission: 'history.execute',
    validatePayload: validateEmptyCommandPayload,
    toEditorActions(command: NativeCommand): readonly EditorAction[] {
      if (command.type !== 'history.redo') return [];
      return [{ type: 'redo' }];
    },
  }),
} satisfies Record<ExtendedNativeCommand['type'], NativeCommandDefinition>);

export const ALL_NATIVE_COMMAND_REGISTRY = Object.freeze({
  ...NATIVE_COMMAND_REGISTRY,
  ...EXTENDED_NATIVE_COMMAND_REGISTRY,
} satisfies Record<NativeCommand['type'], NativeCommandDefinition>);

export function getNativeCommandDefinition(type: string): NativeCommandDefinition | undefined {
  if (!Object.prototype.hasOwnProperty.call(ALL_NATIVE_COMMAND_REGISTRY, type)) {
    return undefined;
  }
  return ALL_NATIVE_COMMAND_REGISTRY[type as keyof typeof ALL_NATIVE_COMMAND_REGISTRY];
}
