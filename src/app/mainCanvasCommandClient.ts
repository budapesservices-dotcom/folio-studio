import { createDocumentAstView, type DocumentAddress, type NativeAstDocumentView, type NativeNodeRef } from '../core/document/ast';
import { classifyNodeChange, hasExtendedNodeChange } from '../core/document/nodeChanges';
import { getActivePage } from '../core/document/project';
import { getProjectDesignTokens } from '../core/document/tokens';
import { getSelectedLayerRootIds, type LayerDropPosition } from '../core/document/layers';
import type { SelectSimilarCriterion } from '../core/document/selectionQueries';
import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  CodeModuleRecord,
  ComponentDefinition,
  ComponentInstanceNode,
  ComponentScope,
  ComponentSlotDefinition,
  ComponentVariantAxis,
  CustomEasingPreset,
  DesignNode,
  DesignTokenCollection,
  FolioApplication,
  FolioDocument,
  FolioPage,
  FolioProject,
  ImageNode,
  LogicGraph,
  RigDefinition,
} from '../core/document/types';
import type {
  NativeCommandContext,
  NativeCommandEnvelope,
  NativeCommandResult,
  NativeCommandTarget,
  NativeCommandTransactionResult,
  NativeNodeTransform,
  NativePermission,
} from '../core/commands/types';
import type { TemplateApplyPlan } from '../core/templates/templateApply';
import type { CanonicalEditorStore, CanonicalEditorStoreWorkspace } from './editorStore';
import { executeNativeCommand, executeNativeCommandTransaction } from './nativeCommandExecutor';
import {
  formatManualTextOverflowNotice,
  planLayerMoveTransaction,
} from '../engines/layout/reparentingTransaction';
import {
  planStructuredLayoutFromSelection,
  validateAutoLayoutConstructionCommit,
  validateStructuredSelectionCommit,
  type AutoLayoutConstructionPlan,
  type StructuredSelectionOptions,
  type StructuredSelectionPlan,
} from '../engines/layout/autoConstruct';

export const WORKSPACE_USER_CAPABILITIES: readonly NativePermission[] = Object.freeze([
  'project.read',
  'project.rename',
  'project.replace',
  'page.create',
  'page.switch',
  'document.read',
  'node.create',
  'node.update',
  'node.transform',
  'node.reorder',
  'node.delete',
  'component.read',
  'component.create',
  'component.update',
  'component.delete',
  'tokens.update',
  'code.update',
  'logic.update',
  'animation.update',
  'rig.update',
  'asset.update',
  'selection.update',
  'history.execute',
]);

let fallbackCommandSequence = 1;

function createCommandId(): string {
  const generated = globalThis.crypto?.randomUUID?.();
  if (generated) return generated;
  const suffix = (fallbackCommandSequence++).toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

/**
 * Strip explicit undefined-valued optional properties so in-memory DesignNodes
 * and Folio documents serialize cleanly through the strict Native Command wire validator.
 */
export function stripUndefinedEntries<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedEntries(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        clean[key] = stripUndefinedEntries(entry);
      }
    }
    return clean as unknown as T;
  }
  return value;
}

export { hasExtendedNodeChange };

/**
 * Builds a validated `NativeNodeTransform` payload entry from `current` -> `node`,
 * omitting zero-sized unchanged dimensions (such as horizontal/vertical line paths)
 * and passing boolean `onCanvas` changes when representable by `node.transform`.
 */
export function buildNativeNodeTransform(
  current: DesignNode | null | undefined,
  node: DesignNode,
): NativeNodeTransform {
  return {
    x: node.x,
    y: node.y,
    ...(node.width > 0 ? { width: node.width } : {}),
    ...(node.height > 0 ? { height: node.height } : {}),
    rotation: node.rotation,
    ...(typeof node.onCanvas === 'boolean' && node.onCanvas !== current?.onCanvas
      ? { onCanvas: node.onCanvas }
      : {}),
  };
}

export interface MainCanvasCommandClientOptions {
  actorId?: string;
  onRejected?: (result: NativeCommandResult) => void;
}

export interface MainCanvasCommandClient {
  readonly workspace: CanonicalEditorStoreWorkspace;
  getActiveAstView(): NativeAstDocumentView;
  getDesignTokens?(): DesignTokenCollection | undefined;
  createEnvelope<TType extends string, TPayload>(
    type: TType,
    target: NativeCommandTarget,
    payload: TPayload,
    description?: string,
    transactionId?: string,
  ): NativeCommandEnvelope<TType, TPayload>;
  executeTransaction(
    commands: readonly NativeCommandEnvelope<string, unknown>[],
    mutationLease?: object,
  ): NativeCommandTransactionResult;
  renameProject(name: string): NativeCommandResult;
  replaceProject(project: FolioProject, description?: string): NativeCommandResult;
  createPage(page: FolioPage, description?: string): NativeCommandResult;
  createPageWithLogic(
    page: FolioPage,
    logicGraph: LogicGraph | null,
    description?: string,
  ): NativeCommandTransactionResult;
  setActivePage(pageId: string, description?: string): NativeCommandResult;
  createApplication(application: FolioApplication, homePage: FolioPage, description?: string): NativeCommandResult;
  setActiveApplication(applicationId: string, description?: string): NativeCommandResult;
  renameApplication(applicationId: string, name: string, description?: string): NativeCommandResult;
  setComponentScope(
    componentId: string,
    scope: ComponentScope,
    applicationId?: string,
    description?: string,
  ): NativeCommandResult;
  setDocumentBackground(background: string, description?: string): NativeCommandResult;
  setDocumentSize(
    width: number,
    height: number,
    description?: string,
    options?: { heightMode?: FolioDocument['heightMode']; minHeight?: number; coalesceKey?: string },
  ): NativeCommandResult;
  setDocumentHeightConfig(
    patch: {
      width?: number;
      height?: number;
      heightMode?: FolioDocument['heightMode'];
      minHeight?: number;
      coalesceKey?: string;
    },
    description?: string,
  ): NativeCommandResult;
  createComponent(
    component: ComponentDefinition,
    description?: string,
    mutationLease?: object,
  ): NativeCommandResult;
  createComponentWithInstance(
    component: ComponentDefinition,
    instance: ComponentInstanceNode,
    description?: string,
    componentLogicGraph?: LogicGraph | null,
  ): NativeCommandTransactionResult;
  syncComponentDocument(
    args: {
      componentId: string;
      document: FolioDocument;
      animations?: AnimationClip[];
      stateMachines?: AnimationStateMachine[];
      updatedAt: string;
      expectedUpdatedAt: string;
      expectedMasterDocument: FolioDocument;
    },
    description?: string,
  ): NativeCommandResult;
  renameComponent(
    args: {
      componentId: string;
      name: string;
      expectedUpdatedAt: string;
      expectedMasterDocument: FolioDocument;
    },
    description?: string,
  ): NativeCommandResult;
  deleteComponent(
    args: {
      componentId: string;
      expectedUpdatedAt: string;
      expectedMasterDocument: FolioDocument;
    },
    description?: string,
    mutationLease?: object,
  ): NativeCommandResult;
  updateComponentContract(
    args: {
      componentId: string;
      variants?: ComponentVariantAxis[];
      slots?: ComponentSlotDefinition[];
      nodeLogicEnabled?: boolean;
      expectedUpdatedAt: string;
      expectedMasterDocument: FolioDocument;
    },
    description?: string,
  ): NativeCommandResult;
  updateDesignTokens(
    designTokens: DesignTokenCollection,
    unbindTokenIds?: readonly string[],
    description?: string,
  ): NativeCommandResult;
  updateCodeModules(
    codeModules: readonly CodeModuleRecord[],
    description?: string,
    coalesceKey?: string,
  ): NativeCommandResult;
  createLogicGraph(graph: LogicGraph, description?: string): NativeCommandResult;
  updateLogicGraph(graph: LogicGraph, description?: string): NativeCommandResult;
  deleteLogicGraph(graphId: string, description?: string): NativeCommandResult;
  createAnimationClip(clip: AnimationClip, description?: string): NativeCommandResult;
  updateAnimationClip(
    clip: AnimationClip,
    description?: string,
    coalesceKey?: string,
  ): NativeCommandResult;
  deleteAnimationClip(clipId: string, description?: string): NativeCommandResult;
  updateCustomEasings(
    customEasings: readonly CustomEasingPreset[],
    description?: string,
  ): NativeCommandResult;
  createStateMachine(
    stateMachine: AnimationStateMachine,
    description?: string,
  ): NativeCommandResult;
  updateStateMachine(
    stateMachine: AnimationStateMachine,
    description?: string,
    coalesceKey?: string,
  ): NativeCommandResult;
  deleteStateMachine(
    stateMachineId: string,
    description?: string,
  ): NativeCommandResult;
  createRig(
    rig: RigDefinition,
    description?: string,
    address?: DocumentAddress,
  ): NativeCommandResult;
  updateRig(
    rig: RigDefinition,
    description?: string,
    coalesceKey?: string,
    address?: DocumentAddress,
  ): NativeCommandResult;
  deleteRig(
    rigId: string,
    description?: string,
    address?: DocumentAddress,
  ): NativeCommandResult;
  upsertAsset(asset: AssetReference, description?: string): NativeCommandResult;
  insertImageWithAsset(
    asset: AssetReference,
    imageNode: ImageNode,
    description?: string,
  ): NativeCommandTransactionResult;
  createNodes(nodes: readonly DesignNode[], description?: string): NativeCommandResult;
  insertTemplateWithLogic(
    nodes: readonly DesignNode[],
    logicGraph: LogicGraph | null,
    description?: string,
  ): NativeCommandTransactionResult;
  applyTemplatePlan(
    plan: TemplateApplyPlan,
    description?: string,
  ): NativeCommandTransactionResult;
  replaceNode(node: DesignNode, description?: string): NativeCommandResult;
  replaceNodes(
    removeIds: readonly string[],
    insertNodes: readonly DesignNode[],
    description?: string,
    selectIds?: readonly string[],
  ): NativeCommandResult;
  commitAutoLayoutConstruction(
    plan: AutoLayoutConstructionPlan | null | undefined,
    description?: string,
  ): NativeCommandResult;
  commitStructuredLayoutFromSelection(
    plan: StructuredSelectionPlan | null | undefined,
    description?: string,
  ): NativeCommandResult;
  constructStructuredLayoutFromSelection(
    nodeIds: readonly string[],
    options?: StructuredSelectionOptions,
    description?: string,
  ): NativeCommandResult;
  replaceNodesWithAsset(
    asset: AssetReference,
    removeIds: readonly string[],
    insertNodes: readonly DesignNode[],
    description?: string,
    selectIds?: readonly string[],
  ): NativeCommandTransactionResult;
  replaceNodeWithNodes(
    nodeId: string,
    nodes: readonly DesignNode[],
    description?: string,
    animationClips?: readonly AnimationClip[],
  ): NativeCommandResult | NativeCommandTransactionResult;
  transformNodes(nodes: readonly DesignNode[], description?: string): NativeCommandResult;
  editNode(node: DesignNode, coalesceKey: string, description?: string): NativeCommandResult;
  setNodesProperties(
    nodeIds: readonly string[],
    properties: { visible?: boolean; locked?: boolean; layerColor?: string | null },
    description?: string,
  ): NativeCommandResult;
  renameNodes(updates: ReadonlyArray<{ nodeId: string; name: string }>, description?: string): NativeCommandResult;
  deleteNodes(nodeIds: readonly string[], description?: string): NativeCommandResult;
  setNodesCanvasState(nodeIds: readonly string[], onCanvas: boolean, description?: string): NativeCommandResult;
  selectNodes(nodeIds: readonly string[], description?: string): NativeCommandResult;
  deselectAll(description?: string): NativeCommandResult;
  invertSelection(description?: string): NativeCommandResult;
  selectSimilar(criterion: SelectSimilarCriterion, description?: string): NativeCommandResult;
  commitEdit(description?: string): NativeCommandResult;
  undo(description?: string): NativeCommandResult;
  redo(description?: string): NativeCommandResult;
  moveLayer(nodeId: string, targetId: string, position: LayerDropPosition): NativeCommandResult;
  moveLayers(nodeIds: readonly string[], targetId: string, position: LayerDropPosition): NativeCommandResult;
  groupLayers(nodeIds: readonly string[]): NativeCommandResult;
  ungroupLayers(nodeIds: readonly string[]): NativeCommandResult;
  createClippingMask(nodeId: string): NativeCommandResult;
  removeClippingMask(nodeId: string): NativeCommandResult;
}

export type WorkspaceCommandClient = MainCanvasCommandClient;

/**
 * Modular UI-to-Engine adapter for all workspace mutations (Main Canvas and Component Canvas).
 *
 * Uses the Read-Only Native AST Facade to construct exact DocumentAddress and
 * NativeNodeRef targets, submits versioned Native Commands through the
 * Canonical Editor Store, and reports structured rejections to the shell.
 */
export function createWorkspaceCommandClient(
  store: CanonicalEditorStore,
  workspace: CanonicalEditorStoreWorkspace,
  options: MainCanvasCommandClientOptions = {},
): WorkspaceCommandClient {
  const actorId = options.actorId ?? (workspace === 'main' ? 'local-main-user' : 'local-component-user');

  const getActiveDocumentAddress = (): DocumentAddress => {
    const project = store.getSnapshot().editorState.project;
    const page = getActivePage(project);
    return {
      projectId: project.metadata.id,
      owner: { kind: 'page', id: page.id },
      documentId: page.document.id,
    };
  };

  const getActiveAstView = (): NativeAstDocumentView => {
    const project = store.getSnapshot().editorState.project;
    const page = getActivePage(project);
    const address: DocumentAddress = {
      projectId: project.metadata.id,
      owner: { kind: 'page', id: page.id },
      documentId: page.document.id,
    };
    return createDocumentAstView(page.document, address);
  };

  const buildContext = (): NativeCommandContext => ({
    projectId: store.getSnapshot().editorState.project.metadata.id,
    principal: { kind: 'user', id: actorId },
    capabilities: WORKSPACE_USER_CAPABILITIES,
    workspace,
  });

  const makeNodeRef = (astView: NativeAstDocumentView, nodeId: string): NativeNodeRef =>
    astView.getNodeRef(nodeId) ?? { document: astView.address, nodeId };

  const createEnvelope = <TType extends string, TPayload>(
    type: TType,
    target: NativeCommandTarget,
    payload: TPayload,
    description?: string,
    transactionId?: string,
  ): NativeCommandEnvelope<TType, TPayload> => {
    const snapshot = store.getSnapshot();
    return {
      protocol: 'folio.native-command',
      protocolVersion: 1,
      commandId: createCommandId(),
      type,
      commandVersion: 1,
      issuedAt: new Date().toISOString(),
      source: {
        workspace,
        actor: { kind: 'user', actorId },
      },
      target,
      payload,
      preconditions: {
        expectedProjectRevision: snapshot.projectRevision,
      },
      ...(transactionId ? { transactionId } : {}),
      ...(description ? { metadata: { description } } : {}),
    };
  };

  const submit = <TType extends string, TPayload>(
    type: TType,
    target: NativeCommandTarget,
    payload: TPayload,
    description?: string,
    mutationLease?: object,
  ): NativeCommandResult => {
    const envelope = createEnvelope(type, target, payload, description);
    const result = executeNativeCommand(store, envelope, buildContext(), mutationLease);
    if (result.status === 'rejected') {
      options.onRejected?.(result);
    }
    return result;
  };

  const makeNoOpResult = (message: string, address?: DocumentAddress): NativeCommandResult => {
    const snapshot = store.getSnapshot();
    return {
      protocolVersion: 1,
      commandId: createCommandId(),
      status: 'no-op',
      code: 'NO_OP',
      message,
      projectId: snapshot.editorState.project.metadata.id,
      projectRevisionBefore: snapshot.projectRevision,
      projectRevisionAfter: snapshot.projectRevision,
      changed: false,
      affectedDocuments: address ? [address] : [],
      affectedNodes: [],
      warnings: [],
    };
  };

  return {
    workspace,
    getActiveAstView,
    getDesignTokens() {
      return getProjectDesignTokens(store.getSnapshot().editorState.project);
    },
    createEnvelope,

    executeTransaction(commands, mutationLease) {
      const result = executeNativeCommandTransaction(store, commands, buildContext(), mutationLease);
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    renameProject(name) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit('project.rename', { kind: 'project', projectId }, { name }, 'Rename project');
    },

    replaceProject(project, description = 'Replace project') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'project.replace',
        { kind: 'project', projectId },
        { project: stripUndefinedEntries(project) },
        description,
      );
    },

    createPage(page, description = 'Create page') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'page.create',
        { kind: 'project', projectId },
        { page: stripUndefinedEntries(page) },
        description,
      );
    },

    createPageWithLogic(page, logicGraph, description = 'Create page from template') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      const transactionId = createCommandId();
      const commands: NativeCommandEnvelope<string, unknown>[] = [
        createEnvelope(
          'page.create',
          { kind: 'project', projectId },
          { page: stripUndefinedEntries(page) },
          description,
          transactionId,
        ),
      ];
      if (logicGraph) {
        commands.push(
          createEnvelope(
            'logic.create-graph',
            { kind: 'project', projectId },
            stripUndefinedEntries({ graph: logicGraph }),
            description,
            transactionId,
          ),
        );
      }
      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    setActivePage(pageId, description = 'Switch active page') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'page.set-active',
        { kind: 'project', projectId },
        { pageId },
        description,
      );
    },

    createApplication(application, homePage, description = 'Create application') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'app.create',
        { kind: 'project', projectId },
        {
          application: stripUndefinedEntries(application),
          homePage: stripUndefinedEntries(homePage),
        },
        description,
      );
    },

    setActiveApplication(applicationId, description = 'Switch active application') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'app.set-active',
        { kind: 'project', projectId },
        { applicationId },
        description,
      );
    },

    renameApplication(applicationId, name, description = 'Rename application') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'app.rename',
        { kind: 'project', projectId },
        { applicationId, name },
        description,
      );
    },

    setComponentScope(componentId, scope, applicationId, description = 'Update component scope') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.set-scope',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          componentId,
          scope,
          ...(scope === 'local' && applicationId ? { applicationId } : {}),
        }),
        description,
      );
    },

    createComponent(component, description = 'Create component', mutationLease) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.create',
        { kind: 'project', projectId },
        { component: stripUndefinedEntries(component) },
        description,
        mutationLease,
      );
    },

    createComponentWithInstance(
      component,
      instance,
      description = 'Insert template as component',
      componentLogicGraph = null,
    ) {
      const astView = getActiveAstView();
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      const transactionId = createCommandId();
      const commands: NativeCommandEnvelope<string, unknown>[] = [
        createEnvelope(
          'component.create',
          { kind: 'project', projectId },
          { component: stripUndefinedEntries(component) },
          description,
          transactionId,
        ),
      ];
      if (componentLogicGraph) {
        commands.push(
          createEnvelope(
            'logic.create-graph',
            { kind: 'project', projectId },
            stripUndefinedEntries({ graph: componentLogicGraph }),
            description,
            transactionId,
          ),
        );
      }
      commands.push(
        createEnvelope(
          'node.create',
          { kind: 'document', address: astView.address },
          { nodes: [stripUndefinedEntries(instance)] },
          description,
          transactionId,
        ),
      );
      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    setDocumentBackground(background, description = 'Update canvas background') {
      const astView = getActiveAstView();
      return submit(
        'document.set-background',
        { kind: 'document', address: astView.address },
        { background },
        description,
      );
    },

    setDocumentSize(width, height, description = 'Resize canvas artboard', sizeOptions) {
      const astView = getActiveAstView();
      const clampedW = Math.max(64, Math.min(8192, Math.round(Number(width))));
      const clampedH = Math.max(64, Math.min(8192, Math.round(Number(height))));
      const payload: {
        width: number;
        height: number;
        heightMode?: FolioDocument['heightMode'];
        minHeight?: number;
        coalesceKey?: string;
      } = { width: clampedW, height: clampedH };
      if (sizeOptions?.heightMode !== undefined) {
        payload.heightMode = sizeOptions.heightMode;
      }
      if (sizeOptions?.minHeight !== undefined) {
        payload.minHeight = Math.max(64, Math.min(8192, Math.round(Number(sizeOptions.minHeight))));
      }
      if (sizeOptions?.coalesceKey) {
        payload.coalesceKey = sizeOptions.coalesceKey;
      }
      return submit(
        'document.set-size',
        { kind: 'document', address: astView.address },
        payload,
        description,
      );
    },

    setDocumentHeightConfig(patch, description = 'Update page height settings') {
      const activeDoc = getActivePage(store.getSnapshot().editorState.project).document;
      const nextWidth = patch.width !== undefined ? patch.width : activeDoc.width;
      const nextHeight = patch.height !== undefined ? patch.height : activeDoc.height;
      return this.setDocumentSize(nextWidth, nextHeight, description, {
        heightMode: patch.heightMode,
        minHeight: patch.minHeight,
        coalesceKey: patch.coalesceKey,
      });
    },

    syncComponentDocument(args, description = 'Sync component master document') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.sync-document',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          componentId: args.componentId,
          document: stripUndefinedEntries(args.document),
          ...(args.animations !== undefined ? { animations: args.animations } : {}),
          ...(args.stateMachines !== undefined ? { stateMachines: args.stateMachines } : {}),
          updatedAt: args.updatedAt,
          expectedUpdatedAt: args.expectedUpdatedAt,
          expectedMasterDocument: stripUndefinedEntries(args.expectedMasterDocument),
        }),
        description,
      );
    },

    renameComponent(args, description = 'Rename component') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.rename',
        { kind: 'project', projectId },
        {
          componentId: args.componentId,
          name: args.name,
          expectedUpdatedAt: args.expectedUpdatedAt,
          expectedMasterDocument: stripUndefinedEntries(args.expectedMasterDocument),
        },
        description,
      );
    },

    deleteComponent(args, description = 'Delete component', mutationLease) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.delete',
        { kind: 'project', projectId },
        {
          componentId: args.componentId,
          expectedUpdatedAt: args.expectedUpdatedAt,
          expectedMasterDocument: stripUndefinedEntries(args.expectedMasterDocument),
        },
        description,
        mutationLease,
      );
    },

    updateComponentContract(args, description = 'Update component contract') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'component.update-contract',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          componentId: args.componentId,
          ...(args.variants !== undefined ? { variants: args.variants } : {}),
          ...(args.slots !== undefined ? { slots: args.slots } : {}),
          ...(args.nodeLogicEnabled !== undefined ? { nodeLogicEnabled: args.nodeLogicEnabled } : {}),
          expectedUpdatedAt: args.expectedUpdatedAt,
          expectedMasterDocument: args.expectedMasterDocument,
        }),
        description,
      );
    },

    updateDesignTokens(designTokens, unbindTokenIds, description = 'Update design tokens') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'tokens.update',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          designTokens,
          ...(unbindTokenIds !== undefined ? { unbindTokenIds: [...unbindTokenIds] } : {}),
        }),
        description,
      );
    },

    updateCodeModules(codeModules, description = 'Update code modules', coalesceKey) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'code.update-modules',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          codeModules,
          ...(coalesceKey ? { coalesceKey } : {}),
        }),
        description,
      );
    },

    createLogicGraph(graph, description = 'Create logic graph') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'logic.create-graph',
        { kind: 'project', projectId },
        stripUndefinedEntries({ graph }),
        description,
      );
    },

    updateLogicGraph(graph, description = 'Update logic graph') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'logic.update-graph',
        { kind: 'project', projectId },
        stripUndefinedEntries({ graph }),
        description,
      );
    },

    deleteLogicGraph(graphId, description = 'Delete logic graph') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'logic.delete-graph',
        { kind: 'project', projectId },
        { graphId },
        description,
      );
    },

    createAnimationClip(clip, description = 'Create animation clip') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'animation.create-clip',
        { kind: 'project', projectId },
        stripUndefinedEntries({ clip }),
        description,
      );
    },

    updateAnimationClip(clip, description = 'Update animation clip', coalesceKey) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'animation.update-clip',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          clip,
          ...(coalesceKey ? { coalesceKey } : {}),
        }),
        description,
      );
    },

    deleteAnimationClip(clipId, description = 'Delete animation clip') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'animation.delete-clip',
        { kind: 'project', projectId },
        { clipId },
        description,
      );
    },

    updateCustomEasings(customEasings, description = 'Update custom easing curves') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'animation.update-custom-easings',
        { kind: 'project', projectId },
        stripUndefinedEntries({ customEasings: [...customEasings] }),
        description,
      );
    },

    createStateMachine(stateMachine, description = 'Create animation state machine') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'state-machine.create',
        { kind: 'project', projectId },
        stripUndefinedEntries({ stateMachine }),
        description,
      );
    },

    updateStateMachine(stateMachine, description = 'Update animation state machine', coalesceKey) {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'state-machine.update',
        { kind: 'project', projectId },
        stripUndefinedEntries({
          stateMachine,
          ...(coalesceKey ? { coalesceKey } : {}),
        }),
        description,
      );
    },

    deleteStateMachine(stateMachineId, description = 'Delete animation state machine') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'state-machine.delete',
        { kind: 'project', projectId },
        { stateMachineId },
        description,
      );
    },

    createRig(rig, description = 'Create bone rig', address) {
      const targetAddress = address ?? getActiveAstView().address;
      return submit(
        'rig.create',
        { kind: 'document', address: targetAddress },
        stripUndefinedEntries({ rig }),
        description,
      );
    },

    updateRig(rig, description = 'Update bone rig', coalesceKey, address) {
      const targetAddress = address ?? getActiveAstView().address;
      return submit(
        'rig.update',
        { kind: 'document', address: targetAddress },
        stripUndefinedEntries({
          rig,
          ...(coalesceKey ? { coalesceKey } : {}),
        }),
        description,
      );
    },

    deleteRig(rigId, description = 'Delete bone rig', address) {
      const targetAddress = address ?? getActiveAstView().address;
      return submit(
        'rig.delete',
        { kind: 'document', address: targetAddress },
        { rigId },
        description,
      );
    },

    upsertAsset(asset, description = 'Add binary asset') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit(
        'asset.upsert',
        { kind: 'project', projectId },
        { asset: stripUndefinedEntries(asset) },
        description,
      );
    },

    insertImageWithAsset(asset, imageNode, description = 'Insert image layer') {
      const astView = getActiveAstView();
      const project = store.getSnapshot().editorState.project;
      const projectId = project.metadata.id;
      const transactionId = createCommandId();
      const alreadyExists = project.assets.some(
        (item) => item.id === asset.id || (asset.sha256 && item.sha256 === asset.sha256),
      );
      const commands: NativeCommandEnvelope<string, unknown>[] = [];
      if (!alreadyExists) {
        commands.push(
          createEnvelope(
            'asset.upsert',
            { kind: 'project', projectId },
            { asset: stripUndefinedEntries(asset) },
            description,
            transactionId,
          ),
        );
      }
      commands.push(
        createEnvelope(
          'node.create',
          { kind: 'document', address: astView.address },
          { nodes: [stripUndefinedEntries(imageNode)] },
          description,
          transactionId,
        ),
      );
      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    createNodes(nodes, description = 'Create nodes') {
      const astView = getActiveAstView();
      if (nodes.length === 0) return makeNoOpResult('No nodes were supplied to create.', astView.address);
      const cleanNodes = nodes.map((node) => stripUndefinedEntries(node));
      return submit('node.create', { kind: 'document', address: astView.address }, { nodes: cleanNodes }, description);
    },

    insertTemplateWithLogic(nodes, logicGraph, description = 'Insert template') {
      const astView = getActiveAstView();
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      const transactionId = createCommandId();
      const cleanNodes = nodes.map((node) => stripUndefinedEntries(node));
      const commands: NativeCommandEnvelope<string, unknown>[] = [
        createEnvelope(
          'node.create',
          { kind: 'document', address: astView.address },
          { nodes: cleanNodes },
          description,
          transactionId,
        ),
      ];
      if (logicGraph) {
        commands.push(
          createEnvelope(
            'logic.create-graph',
            { kind: 'project', projectId },
            stripUndefinedEntries({ graph: logicGraph }),
            description,
            transactionId,
          ),
        );
      }
      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    applyTemplatePlan(plan, description) {
      const astView = getActiveAstView();
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      const transactionId = createCommandId();
      const label = description ?? plan.summary;
      const commands: NativeCommandEnvelope<string, unknown>[] = [];

      // 1. Upsert referenced assets before any nodes/components/pages reference them.
      for (const asset of plan.assetsToUpsert) {
        commands.push(
          createEnvelope(
            'asset.upsert',
            { kind: 'project', projectId },
            { asset: stripUndefinedEntries(asset) },
            label,
            transactionId,
          ),
        );
      }

      // 2. Create Component Masters (already topologically ordered: dependencies before parents).
      for (const component of plan.componentsToCreate) {
        commands.push(
          createEnvelope(
            'component.create',
            { kind: 'project', projectId },
            { component: stripUndefinedEntries(component) },
            label,
            transactionId,
          ),
        );
      }

      // 3. Create Pages. If multiple pages are created, emit the primary activated page last so
      // `page.create` naturally leaves it active without calling `page.set-active` (which resets history).
      const orderedPages =
        plan.pagesToCreate.length > 1 && plan.activatePageId
          ? [
              ...plan.pagesToCreate.filter((page) => page.id !== plan.activatePageId),
              ...plan.pagesToCreate.filter((page) => page.id === plan.activatePageId),
            ]
          : plan.pagesToCreate;

      for (const page of orderedPages) {
        commands.push(
          createEnvelope(
            'page.create',
            { kind: 'project', projectId },
            { page: stripUndefinedEntries(page) },
            label,
            transactionId,
          ),
        );
      }

      // Determine the document address that will be active when node/rig commands execute.
      const targetPage =
        orderedPages.length > 0
          ? orderedPages[orderedPages.length - 1]
          : null;
      const canvasTargetAddress: DocumentAddress = targetPage
        ? {
            projectId,
            owner: { kind: 'page', id: targetPage.id },
            documentId: targetPage.document.id,
          }
        : astView.address;

      // 4. Create Canvas nodes / linked component instances on the target document.
      if (plan.nodesToCreate.length > 0) {
        commands.push(
          createEnvelope(
            'node.create',
            { kind: 'document', address: canvasTargetAddress },
            { nodes: plan.nodesToCreate.map((node) => stripUndefinedEntries(node)) },
            label,
            transactionId,
          ),
        );
      }

      // 5. Create standalone rigs on the target document before animations referencing those rigs.
      for (const rig of plan.rigsToCreate) {
        commands.push(
          createEnvelope(
            'rig.create',
            { kind: 'document', address: canvasTargetAddress },
            stripUndefinedEntries({ rig }),
            label,
            transactionId,
          ),
        );
      }

      // 6. Create animation clips before state machines referencing them.
      for (const clip of plan.animationsToCreate) {
        commands.push(
          createEnvelope(
            'animation.create-clip',
            { kind: 'project', projectId },
            stripUndefinedEntries({ clip }),
            label,
            transactionId,
          ),
        );
      }

      // 7. Create animation state machines.
      for (const stateMachine of plan.stateMachinesToCreate) {
        commands.push(
          createEnvelope(
            'state-machine.create',
            { kind: 'project', projectId },
            stripUndefinedEntries({ stateMachine }),
            label,
            transactionId,
          ),
        );
      }

      // 8. Create Node Logic graphs.
      for (const graph of plan.logicGraphsToCreate) {
        commands.push(
          createEnvelope(
            'logic.create-graph',
            { kind: 'project', projectId },
            stripUndefinedEntries({ graph }),
            label,
            transactionId,
          ),
        );
      }

      if (commands.length === 0) {
        const snapshot = store.getSnapshot();
        return {
          protocolVersion: 1,
          transactionId,
          status: 'applied',
          code: 'NO_OP',
          message: 'Template apply plan contained no workspace changes.',
          projectId,
          projectRevisionBefore: snapshot.projectRevision,
          projectRevisionAfter: snapshot.projectRevision,
          changed: false,
          commandResults: [],
          affectedDocuments: [],
          affectedNodes: [],
          warnings: [],
        };
      }

      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed =
          result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    replaceNode(node, description = 'Replace node') {
      const astView = getActiveAstView();
      const ref = makeNodeRef(astView, node.id);
      return submit('node.replace', { kind: 'node', ref }, { node: stripUndefinedEntries(node) }, description);
    },

    replaceNodes(removeIds, insertNodes, description = 'Replace nodes', selectIds) {
      const astView = getActiveAstView();
      if (removeIds.length === 0 && insertNodes.length === 0) {
        return makeNoOpResult('No nodes were supplied to replace.', astView.address);
      }
      const cleanInsert = insertNodes.map((node) => stripUndefinedEntries(node));
      return submit(
        'node.replace-many',
        { kind: 'document', address: astView.address },
        {
          removeIds: [...removeIds],
          insertNodes: cleanInsert,
          ...(selectIds !== undefined ? { selectIds: [...selectIds] } : {}),
        },
        description,
      );
    },

    commitAutoLayoutConstruction(plan, description) {
      const astView = getActiveAstView();
      const snapshot = store.getSnapshot();
      const liveNodes = astView.getPaintOrder();
      const validation = validateAutoLayoutConstructionCommit(liveNodes, plan, {
        tokens: getProjectDesignTokens(snapshot.editorState.project),
      });

      if (!validation.ok) {
        const rejectedResult: NativeCommandResult = {
          protocolVersion: 1,
          commandId: createCommandId(),
          status: 'rejected',
          code: validation.code,
          message: validation.reason,
          projectId: snapshot.editorState.project.metadata.id,
          projectRevisionBefore: snapshot.projectRevision,
          projectRevisionAfter: snapshot.projectRevision,
          changed: false,
          affectedDocuments: [astView.address],
          affectedNodes: [],
          warnings: [{ code: validation.code, message: validation.reason }],
        };
        options.onRejected?.(rejectedResult);
        return rejectedResult;
      }

      const resolvedDescription =
        description ??
        (plan?.isMultiLevel
          ? `Construct multi-level Auto-Layout (${plan.synthesizedFrames.length} nested groups)`
          : `Construct ${plan?.rootMode === 'grid' ? 'Grid' : 'Stack'} Auto-Layout`);

      return this.replaceNodes(
        [...validation.payload.removeIds],
        [...validation.payload.insertNodes],
        resolvedDescription,
        [...validation.payload.selectIds],
      );
    },

    commitStructuredLayoutFromSelection(plan, description) {
      const astView = getActiveAstView();
      const snapshot = store.getSnapshot();
      const liveNodes = astView.getPaintOrder();
      const tokens = getProjectDesignTokens(snapshot.editorState.project);
      const validation = validateStructuredSelectionCommit(liveNodes, plan, { tokens });

      if (!validation.ok) {
        const rejectedResult: NativeCommandResult = {
          protocolVersion: 1,
          commandId: createCommandId(),
          status: 'rejected',
          code: validation.code,
          message: validation.reason,
          projectId: snapshot.editorState.project.metadata.id,
          projectRevisionBefore: snapshot.projectRevision,
          projectRevisionAfter: snapshot.projectRevision,
          changed: false,
          affectedDocuments: [astView.address],
          affectedNodes: [],
          warnings: [{ code: validation.code, message: validation.reason }],
        };
        options.onRejected?.(rejectedResult);
        return rejectedResult;
      }

      if (plan?.isNoOpAlreadyStructured || validation.payload.insertNodes.length === 0) {
        return makeNoOpResult(
          'Selection is already structured; skipped duplicate wrapper creation.',
          astView.address,
        );
      }

      const resolvedDescription =
        description ??
        (plan?.rootMode === 'grid'
          ? 'Group selection as Grid layout'
          : plan?.rootMode === 'flex'
            ? plan.isMultiLevel
              ? `Group selection as nested Auto-Layout (${plan.synthesizedFrames.length} containers)`
              : 'Group selection as Flex Auto-Layout'
            : plan?.inferredKind === 'overlay'
              ? 'Group selection as Overlay composition'
              : 'Group selection as Freeform container');

      return this.replaceNodes(
        [...validation.payload.removeIds],
        [...validation.payload.insertNodes],
        resolvedDescription,
        [...validation.payload.selectIds],
      );
    },

    constructStructuredLayoutFromSelection(nodeIds, selectionOptions, description) {
      const astView = getActiveAstView();
      const snapshot = store.getSnapshot();
      const liveNodes = astView.getPaintOrder();
      const tokens = getProjectDesignTokens(snapshot.editorState.project);
      const plan = planStructuredLayoutFromSelection(liveNodes, nodeIds, {
        ...selectionOptions,
        tokens,
      });
      if (!plan) {
        return makeNoOpResult('Select at least 2 layers to construct structured layout.', astView.address);
      }
      return this.commitStructuredLayoutFromSelection(plan, description);
    },

    replaceNodesWithAsset(
      asset,
      removeIds,
      insertNodes,
      description = 'Render selection to SVG',
      selectIds,
    ) {
      const astView = getActiveAstView();
      const project = store.getSnapshot().editorState.project;
      const projectId = project.metadata.id;
      const transactionId = createCommandId();
      const alreadyExists = project.assets.some(
        (item) => item.id === asset.id || (asset.sha256 && item.sha256 === asset.sha256),
      );
      const commands: NativeCommandEnvelope<string, unknown>[] = [];
      if (!alreadyExists) {
        commands.push(
          createEnvelope(
            'asset.upsert',
            { kind: 'project', projectId },
            { asset: stripUndefinedEntries(asset) },
            description,
            transactionId,
          ),
        );
      }
      const cleanInsert = insertNodes.map((node) => stripUndefinedEntries(node));
      commands.push(
        createEnvelope(
          'node.replace-many',
          { kind: 'document', address: astView.address },
          {
            removeIds: [...removeIds],
            insertNodes: cleanInsert,
            ...(selectIds !== undefined ? { selectIds: [...selectIds] } : {}),
          },
          description,
          transactionId,
        ),
      );
      const result = executeNativeCommandTransaction(store, commands, buildContext());
      if (result.status === 'rejected' && result.commandResults.length > 0) {
        const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
        if (failed) options.onRejected?.(failed);
      }
      return result;
    },

    replaceNodeWithNodes(nodeId, nodes, description = 'Replace node with nodes', animationClips) {
      const astView = getActiveAstView();
      if (nodes.length === 0) {
        return makeNoOpResult('No replacement nodes were supplied.', astView.address);
      }
      const cleanNodes = nodes.map((node) => stripUndefinedEntries(node));
      if (animationClips && animationClips.length > 0) {
        const projectId = store.getSnapshot().editorState.project.metadata.id;
        const transactionId = createCommandId();
        const commands: NativeCommandEnvelope<string, unknown>[] = [
          createEnvelope(
            'node.split',
            { kind: 'document', address: astView.address },
            { nodeId, nodes: cleanNodes },
            description,
            transactionId,
          ),
          ...animationClips.map((clip) =>
            createEnvelope(
              'animation.create-clip',
              { kind: 'project', projectId },
              stripUndefinedEntries({ clip }),
              description,
              transactionId,
            ),
          ),
        ];
        const result = executeNativeCommandTransaction(store, commands, buildContext());
        if (result.status === 'rejected' && result.commandResults.length > 0) {
          const failed = result.commandResults[result.failedCommandIndex ?? result.commandResults.length - 1];
          if (failed) options.onRejected?.(failed);
        }
        return result;
      }
      return submit(
        'node.split',
        { kind: 'document', address: astView.address },
        { nodeId, nodes: cleanNodes },
        description,
      );
    },

    transformNodes(nodes, description = 'Transform nodes') {
      const astView = getActiveAstView();
      if (nodes.length === 0) return makeNoOpResult('No nodes were supplied to transform.', astView.address);

      // Canvas resizes (scaled text fontSize, PathNode anchor scaling, or Scale
      // tool K stroke/radius scaling) carry style/point changes beyond x/y/w/h.
      // Single-node updates route through node.replace; multi-node updates route
      // through node.update-many while preserving atomic single-step undo history.
      const hasExtendedGeometryOrStyleChange = nodes.some((node) =>
        classifyNodeChange(astView.getNode(node.id), node).hasExtendedChange,
      );
      if (hasExtendedGeometryOrStyleChange) {
        if (nodes.length === 1) {
          return submit(
            'node.replace',
            { kind: 'node', ref: makeNodeRef(astView, nodes[0].id) },
            { node: stripUndefinedEntries(nodes[0]) },
            description,
          );
        }
        return submit(
          'node.update-many',
          { kind: 'document', address: astView.address },
          { nodes: nodes.map((node) => stripUndefinedEntries(node)) },
          description,
        );
      }

      const entries = nodes.map((node) => ({
        ref: makeNodeRef(astView, node.id),
        transform: buildNativeNodeTransform(astView.getNode(node.id), node),
      }));
      return submit('node.transform', { kind: 'document', address: astView.address }, { nodes: entries }, description);
    },

    editNode(node, coalesceKey, description = 'Edit node properties') {
      const address = getActiveDocumentAddress();
      return submit(
        'node.edit',
        { kind: 'document', address },
        { node: stripUndefinedEntries(node), coalesceKey },
        description,
      );
    },

    setNodesProperties(nodeIds, properties, description = 'Update layer properties') {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected for property update.', astView.address);
      const cleanProperties: { visible?: boolean; locked?: boolean; layerColor?: string | null } = {};
      if (properties.visible !== undefined) cleanProperties.visible = properties.visible;
      if (properties.locked !== undefined) cleanProperties.locked = properties.locked;
      if ('layerColor' in properties) cleanProperties.layerColor = properties.layerColor ?? null;
      return submit(
        'node.set-properties',
        { kind: 'document', address: astView.address },
        {
          nodes: uniqueIds.map((id) => makeNodeRef(astView, id)),
          properties: cleanProperties,
        },
        description,
      );
    },

    renameNodes(updates, description = 'Rename layers') {
      const astView = getActiveAstView();
      if (updates.length === 0) return makeNoOpResult('No layers selected for rename.', astView.address);
      return submit(
        'node.rename',
        { kind: 'document', address: astView.address },
        {
          updates: updates.map((entry) => ({ ref: makeNodeRef(astView, entry.nodeId), name: entry.name })),
        },
        description,
      );
    },

    deleteNodes(nodeIds, description = 'Delete layers') {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected for deletion.', astView.address);
      return submit(
        'node.delete',
        { kind: 'document', address: astView.address },
        { nodes: uniqueIds.map((id) => makeNodeRef(astView, id)) },
        description,
      );
    },

    setNodesCanvasState(nodeIds, onCanvas, description = 'Update canvas placement') {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected for canvas placement.', astView.address);
      return submit(
        'node.set-canvas-state',
        { kind: 'document', address: astView.address },
        { nodes: uniqueIds.map((id) => makeNodeRef(astView, id)), onCanvas },
        description,
      );
    },

    selectNodes(nodeIds, description = 'Select layers') {
      const address = getActiveDocumentAddress();
      return submit(
        'selection.set',
        { kind: 'document', address },
        { nodeIds: [...nodeIds] },
        description,
      );
    },

    deselectAll(description = 'Deselect layers') {
      const astView = getActiveAstView();
      return submit(
        'selection.deselect',
        { kind: 'document', address: astView.address },
        {},
        description,
      );
    },

    invertSelection(description = 'Invert selection') {
      const astView = getActiveAstView();
      return submit(
        'selection.invert',
        { kind: 'document', address: astView.address },
        {},
        description,
      );
    },

    selectSimilar(criterion, description = `Select similar (${criterion})`) {
      const astView = getActiveAstView();
      return submit(
        'selection.select-similar',
        { kind: 'document', address: astView.address },
        { criterion },
        description,
      );
    },

    commitEdit(description = 'Commit coalesced edit') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit('history.commit-edit', { kind: 'project', projectId }, {}, description);
    },

    undo(description = 'Undo') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit('history.undo', { kind: 'project', projectId }, {}, description);
    },

    redo(description = 'Redo') {
      const projectId = store.getSnapshot().editorState.project.metadata.id;
      return submit('history.redo', { kind: 'project', projectId }, {}, description);
    },

    moveLayer(nodeId, targetId, position) {
      return this.moveLayers([nodeId], targetId, position);
    },

    moveLayers(nodeIds, targetId, position) {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected to move.', astView.address);

      const snapshot = store.getSnapshot();
      const liveNodes = astView.getPaintOrder();
      const plan = planLayerMoveTransaction(
        liveNodes,
        uniqueIds,
        targetId,
        position,
        getProjectDesignTokens(snapshot.editorState.project),
      );

      const overflowNotice = formatManualTextOverflowNotice(plan.overflowIssues);
      if (plan.blocked) {
        const rejectedResult: NativeCommandResult = {
          protocolVersion: 1,
          commandId: createCommandId(),
          status: 'rejected',
          code: 'LAYOUT_OVERFLOW_UNSAFE',
          message:
            plan.blockReason ??
            overflowNotice ??
            'Operation blocked: manual fixed size exceeds target Flex container content area.',
          projectId: snapshot.editorState.project.metadata.id,
          projectRevisionBefore: snapshot.projectRevision,
          projectRevisionAfter: snapshot.projectRevision,
          changed: false,
          affectedDocuments: [astView.address],
          affectedNodes: [],
          warnings: overflowNotice
            ? [{ code: 'LAYOUT_OVERFLOW_UNSAFE', message: overflowNotice }]
            : [],
        };
        options.onRejected?.(rejectedResult);
        return rejectedResult;
      }

      if (plan.replacementPayload && plan.synthesizedFrames && plan.synthesizedFrames.length > 0) {
        return this.replaceNodes(
          [...plan.replacementPayload.removeIds],
          [...plan.replacementPayload.insertNodes],
          `Move and structure ${uniqueIds.length} layers into Flex`,
          [...plan.replacementPayload.selectIds],
        );
      }

      if (plan.updatedNodes.length === 0) {
        const directResult =
          uniqueIds.length === 1
            ? submit(
                'layer.move',
                { kind: 'document', address: astView.address },
                {
                  node: makeNodeRef(astView, uniqueIds[0]),
                  target: makeNodeRef(astView, targetId),
                  position,
                },
                'Move layer',
              )
            : submit(
                'layer.move-many',
                { kind: 'document', address: astView.address },
                {
                  nodes: uniqueIds.map((id) => makeNodeRef(astView, id)),
                  target: makeNodeRef(astView, targetId),
                  position,
                },
                'Move layers',
              );
        if (overflowNotice && directResult.status === 'applied') {
          return {
            ...directResult,
            warnings: [
              ...directResult.warnings,
              { code: 'MANUAL_TEXT_OVERFLOW_PROTECTED', message: overflowNotice },
            ],
          };
        }
        return directResult;
      }

      const transactionId = createCommandId();
      const description = uniqueIds.length === 1 ? 'Move layer' : 'Move layers';
      const moveCommand =
        uniqueIds.length === 1
          ? createEnvelope(
              'layer.move',
              { kind: 'document', address: astView.address },
              {
                node: makeNodeRef(astView, uniqueIds[0]),
                target: makeNodeRef(astView, targetId),
                position,
              },
              description,
              transactionId,
            )
          : createEnvelope(
              'layer.move-many',
              { kind: 'document', address: astView.address },
              {
                nodes: uniqueIds.map((id) => makeNodeRef(astView, id)),
                target: makeNodeRef(astView, targetId),
                position,
              },
              description,
              transactionId,
            );

      const updateCommand =
        plan.updatedNodes.length === 1
          ? createEnvelope(
              'node.replace',
              { kind: 'node', ref: makeNodeRef(astView, plan.updatedNodes[0].id) },
              { node: stripUndefinedEntries(plan.updatedNodes[0]) },
              description,
              transactionId,
            )
          : createEnvelope(
              'node.update-many',
              { kind: 'document', address: astView.address },
              { nodes: plan.updatedNodes.map((n) => stripUndefinedEntries(n)) },
              description,
              transactionId,
            );

      const txResult = executeNativeCommandTransaction(
        store,
        [moveCommand, updateCommand],
        buildContext(),
      );
      if (txResult.status === 'rejected' && txResult.commandResults.length > 0) {
        const failed =
          txResult.commandResults[txResult.failedCommandIndex ?? txResult.commandResults.length - 1];
        if (failed) {
          options.onRejected?.(failed);
          return failed;
        }
      }
      const primaryResult = txResult.commandResults[0];
      if (primaryResult) {
        return {
          ...primaryResult,
          status: txResult.status,
          code: txResult.code,
          changed: txResult.changed,
          projectRevisionBefore: txResult.projectRevisionBefore,
          projectRevisionAfter: txResult.projectRevisionAfter,
          affectedDocuments: txResult.affectedDocuments,
          affectedNodes: txResult.affectedNodes,
          warnings:
            overflowNotice && txResult.status === 'applied'
              ? [
                  ...primaryResult.warnings,
                  { code: 'MANUAL_TEXT_OVERFLOW_PROTECTED', message: overflowNotice },
                ]
              : primaryResult.warnings,
        };
      }
      return makeNoOpResult(txResult.message, astView.address);
    },

    groupLayers(nodeIds) {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected to group.', astView.address);

      const liveNodes = astView.getPaintOrder();
      const liveById = new Map(liveNodes.map((n) => [n.id, n]));
      // Preserve native NOT_FOUND rejection if any requested node ID does not exist
      if (uniqueIds.some((id) => !liveById.has(id))) {
        return submit(
          'layer.group',
          { kind: 'document', address: astView.address },
          { nodes: uniqueIds.map((id) => makeNodeRef(astView, id)) },
          'Group layers',
        );
      }

      const rootIds = getSelectedLayerRootIds(liveNodes, uniqueIds);
      if (rootIds.length === 0) {
        return makeNoOpResult('No layers selected to group.', astView.address);
      }

      // Single-root grouping:
      // - Already-structured containers (Flex, Grid, Overlay, or Freeform from our engine) stay idempotent.
      // - Plain legacy Groups or layers with sub-layers preserve legacy single-root `layer.group` wrapping.
      if (rootIds.length === 1) {
        const snapshot = store.getSnapshot();
        const tokens = getProjectDesignTokens(snapshot.editorState.project);
        const idempotencyPlan = planStructuredLayoutFromSelection(liveNodes, rootIds, {
          tokens,
          rootContainerType: 'group',
        });
        if (idempotencyPlan?.isNoOpAlreadyStructured) {
          return makeNoOpResult(
            'Selection is already structured; skipped duplicate wrapper creation.',
            astView.address,
          );
        }
        return submit(
          'layer.group',
          { kind: 'document', address: astView.address },
          { nodes: uniqueIds.map((id) => makeNodeRef(astView, id)) },
          'Group layers',
        );
      }

      // Multi-root selection (2+ distinct roots): route through Freeform-to-Structured Layout Engine
      // synthesizing structured Group container(s) (Flex / Grid / Nested Flex / Overlay / Freeform)
      // in a single atomic Native Command transaction (1 Undo / 1 Redo step).
      return this.constructStructuredLayoutFromSelection(
        uniqueIds,
        { rootContainerType: 'group' },
        'Group layers',
      );
    },

    ungroupLayers(nodeIds) {
      const astView = getActiveAstView();
      const uniqueIds = [...new Set(nodeIds)];
      if (uniqueIds.length === 0) return makeNoOpResult('No layers selected to ungroup.', astView.address);
      return submit(
        'layer.ungroup',
        { kind: 'document', address: astView.address },
        { nodes: uniqueIds.map((id) => makeNodeRef(astView, id)) },
        'Ungroup layers',
      );
    },

    createClippingMask(nodeId) {
      const astView = getActiveAstView();
      return submit(
        'layer.create-clipping-mask',
        { kind: 'document', address: astView.address },
        { node: makeNodeRef(astView, nodeId) },
        'Create clipping mask',
      );
    },

    removeClippingMask(nodeId) {
      const astView = getActiveAstView();
      return submit(
        'layer.remove-clipping-mask',
        { kind: 'document', address: astView.address },
        { node: makeNodeRef(astView, nodeId) },
        'Remove clipping mask',
      );
    },
  };
}

export function createMainCanvasCommandClient(
  store: CanonicalEditorStore,
  options: MainCanvasCommandClientOptions = {},
): MainCanvasCommandClient {
  return createWorkspaceCommandClient(store, 'main', options);
}

export function createComponentCanvasCommandClient(
  store: CanonicalEditorStore,
  options: MainCanvasCommandClientOptions = {},
): WorkspaceCommandClient {
  return createWorkspaceCommandClient(store, 'component', options);
}
