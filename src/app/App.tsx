import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { getActiveApplication, getProjectApplications } from '../core/document/applications';
import { getComponentOverrideTargets } from '../core/document/components';
import { getActiveDocument, getActivePage } from '../core/document/project';
import { getStudioToolMetadata } from '../engines/canvas/tools/studioRegistry';
import type { StudioClipboardPayload } from './nodeClipboard';
import { getActiveEditorContext, type EditorTarget } from './editorContext';
import { getWindowZIndex } from './windowManager';
import { DEFAULT_TOOLBAR_HINT } from './ToolbarHintBar';
import { mergeProjectAssets } from './renderSelectionToSvg';
import type { NodeLogicOwnerContext } from './workspace/nodeLogicGraphHelpers';
import { useWorkspaceStores } from './useWorkspaceStores';
import { useWorkspaceWindows } from './workspace/useWorkspaceWindows';
import { useWorkspaceToolState } from './workspace/useWorkspaceToolState';
import { useWorkspaceChromeEffects } from './workspace/useWorkspaceChromeEffects';
import { useWorkspaceChromeActions } from './workspace/useWorkspaceChromeActions';
import { useWorkspaceDialogs } from './workspace/useWorkspaceDialogs';
import { buildMainPageRigDockProps, useWorkspaceMotionBridge } from './workspace/useWorkspaceMotionBridge';
import { usePanelResizeController } from './workspace/usePanelResizeController';
import { useComponentMasterLifecycle } from './workspace/useComponentMasterLifecycle';
import { useWorkspaceShortcuts } from './workspace/useWorkspaceShortcuts';
import { useLayerPanelController } from './workspace/useLayerPanelController';
import { useSelectionAndVectorActions } from './workspace/useSelectionAndVectorActions';
import { useProjectFileLifecycle } from './workspace/useProjectFileLifecycle';
import { usePageAndTemplateActions } from './workspace/usePageAndTemplateActions';
import { useDesignSystemActions } from './workspace/useDesignSystemActions';
import { useMediaAndFontsLifecycle } from './workspace/useMediaAndFontsLifecycle';
import { useWorkspaceDerivedActions } from './workspace/useWorkspaceDerivedActions';
import { useCanvasPathStudioBridge } from './workspace/useCanvasPathStudioBridge';
import { useQuickInteractionActions } from './workspace/useQuickInteractionActions';
import { MemoGlobalToolbar, WorkspacePreferencesRecoveryBanner } from './workspace/GlobalToolbar';
import { ToolRail } from './workspace/ToolRail';
import { LayersPanel } from './workspace/LayersPanel';
import { MainCanvasWindow } from './workspace/CanvasWindows';
import { PagesRackPanel } from './workspace/PagesRackPanel';
import { MemoComponentRackPanel } from './workspace/ComponentRackPanel';
import { StatusBar } from './workspace/StatusBar';
import { WorkspaceInspectorHost } from './workspace/WorkspaceInspectorHost';
import { WorkspaceSecondaryWindowsHost } from './workspace/WorkspaceSecondaryWindowsHost';
import { WorkspaceShellOverlays } from './workspace/WorkspaceShellOverlays';
import { isNodeLogicWorkspaceActive, shouldShowGlobalToolRail } from './workspace/workspaceWindowVisibility';
import { useRigEditorController } from './workspace/useRigEditorController';
import type { DocumentRigPoseInput, PrototypeScopeAST } from '../core/document/types';
import type { WorkspaceToolMode } from '../engines/canvas/tools/types';
import type { PrototypeNodeOverride, PrototypeRuntimeSnapshot } from '../engines/prototype/runtime';

type PrototypeCanvasMode = 'edit' | 'interact';

interface PrototypeScopeUiMemory {
  mode: PrototypeCanvasMode;
  editPreviewStateId: string | null;
  autoRevealNodeIds: string[];
}

const DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY: PrototypeScopeUiMemory = {
  mode: 'edit',
  editPreviewStateId: null,
  autoRevealNodeIds: [],
};

function readPrototypeScopeUiMemory(): Record<string, PrototypeScopeUiMemory> {
  try {
    const raw = localStorage.getItem('folio.prototype-canvas.editor-memory.v1');
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, PrototypeScopeUiMemory> = {};
    for (const [scopeId, value] of Object.entries(parsed)) {
      if (!scopeId || scopeId.length > 256 || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      result[scopeId] = {
        mode: record.mode === 'interact' ? 'interact' : 'edit',
        editPreviewStateId: typeof record.editPreviewStateId === 'string' && record.editPreviewStateId.length <= 128
          ? record.editPreviewStateId
          : null,
        autoRevealNodeIds: Array.isArray(record.autoRevealNodeIds)
          ? [...new Set(record.autoRevealNodeIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 512)
          : [],
      };
    }
    return result;
  } catch {
    return {};
  }
}

function resolvePrototypeStateOverrides(
  scope: PrototypeScopeAST | undefined,
  previewStateId: string | null,
): Readonly<Record<string, PrototypeNodeOverride>> {
  if (!scope) return {};
  const stateId = previewStateId && scope.states[previewStateId]
    ? previewStateId
    : scope.initialStateId;
  const state = scope.states[stateId];
  if (!state) return {};
  return Object.fromEntries(Object.entries(state.propertyOverrides).map(([nodeId, properties]) => [
    nodeId,
    properties as PrototypeNodeOverride,
  ]));
}

function collectHiddenLayerAncestors(
  nodes: readonly { id: string; parentId?: string | null; visible: boolean }[],
  nodeId: string,
): string[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const result: string[] = [];
  const visited = new Set<string>();
  let current = nodeById.get(nodeId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (!current.visible) result.push(current.id);
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return result;
}

export function App() {
  const [activeEditorId, setActiveEditorId] = useState<EditorTarget>('main');
  const [notice, setNotice] = useState('');
  const [prototypeVisibilityByScope, setPrototypeVisibilityByScope] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('folio.prototype-canvas.visibility.v1');
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([key, value]) =>
        key.length <= 256 && typeof value === 'boolean'));
    } catch {
      return {};
    }
  });
  // Editor-only prototype state: never part of FolioProject, .flop JSON or export payloads.
  const [prototypeUiMemoryByScope, setPrototypeUiMemoryByScope] = useState<Record<string, PrototypeScopeUiMemory>>(
    readPrototypeScopeUiMemory,
  );
  const [logicRuntimeState, setLogicRuntimeState] = useState<{
    readonly scope: 'page' | 'component' | 'project';
    readonly targetId?: string;
    readonly nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
    readonly explicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  } | null>(null);
  const handleLogicRuntimeSnapshotChange = useCallback(
    (
      snapshot: PrototypeRuntimeSnapshot | null,
      scope: 'page' | 'component' | 'project',
      targetId?: string,
    ) => {
      if (!snapshot || Object.keys(snapshot.nodeOverrides).length === 0) {
        setLogicRuntimeState(null);
        return;
      }
      setLogicRuntimeState({
        scope,
        targetId,
        nodeOverrides: snapshot.nodeOverrides,
        explicitNodeOverrides: snapshot.explicitNodeOverrides,
      });
    },
    [],
  );
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const nodeLogicLeftSidebarPortalRef = useRef<HTMLDivElement>(null);
  const nodeLogicRightSidebarPortalRef = useRef<HTMLDivElement>(null);
  const selectionSourceRef = useRef<'layers' | 'canvas'>('canvas');
  const clipboardRef = useRef<StudioClipboardPayload | null>(null);
  const setProjectNameEditingRef = useRef<(editing: boolean) => void>(() => {});
  const chromeActionsRef = useRef<ReturnType<typeof useWorkspaceChromeActions> | null>(null);
  const editingComponentIdRef = useRef<string | null>(null);
  const resetEditingComponentRef = useRef<() => void>(() => {});
  const activeBreakpointRef = useRef<'desktop' | 'tablet' | 'mobile'>('desktop');

  // Canonical & component editor stores + Native Command Engine clients
  const {
    canonicalStore,
    componentStore,
    state,
    componentState,
    componentInitialProject,
    mainCommandClient,
    componentCommandClient,
    getCommandClient,
    getCanonicalRevision,
    getCanonicalProject,
    subscribeCanonicalStore,
  } = useWorkspaceStores({ onRejectedNotice: setNotice });

  // Workspace windows, panel resize & shell tool/menu/rack state
  const [pageRigModeActive, setPageRigModeActive] = useState(false);
  const [mainRigPosesByRigId, setMainRigPosesByRigId] = useState<DocumentRigPoseInput>({});
  const [componentRigPosesByRigId, setComponentRigPosesByRigId] = useState<DocumentRigPoseInput>({});
  const deleteSelectedBoneRef = useRef<(() => void) | null>(null);
  const hasSelectedBoneRef = useRef(false);

  const windows = useWorkspaceWindows({ setActiveEditorId, setNotice });
  const workspaceToolMode: WorkspaceToolMode =
    windows.animationWorkspaceOpen || (activeEditorId === 'main' && pageRigModeActive)
      ? 'animation'
      : 'design';
  const effectiveToolEditorId: EditorTarget = windows.animationWorkspaceOpen ? 'component' : activeEditorId;
  const panelResize = usePanelResizeController({
    appShellRef,
    layersVisible: windows.layersVisible,
    inspectorVisible: windows.inspectorVisible,
  });
  const toolShell = useWorkspaceToolState({
    activeEditorId: effectiveToolEditorId, workspaceToolMode,
    resizingPanelRef: panelResize.resizingPanelRef,
    setActiveEditorId,
    setPagesRackOpen: windows.setPagesRackOpen,
    setComponentRackOpen: windows.setComponentRackOpen,
    onToolLoadError: setNotice,
  });

  const activeDocument = getActiveDocument(state.project);
  const componentDocument = getActiveDocument(componentState.project);
  const getEditingComponentId = useCallback(() => editingComponentIdRef.current, []);
  const resetEditingComponent = useCallback(() => resetEditingComponentRef.current(), []);
  const getActiveBreakpoint = useCallback(() => activeBreakpointRef.current, []);

  // Project hydration, revision-fenced autosave & .flop / SVG / PNG export
  const fileLifecycle = useProjectFileLifecycle({
    project: state.project,
    componentProject: componentState.project,
    componentDocument,
    activeEditorId,
    getActiveBreakpoint,
    getEditingComponentId,
    onResetEditingComponent: resetEditingComponent,
    mainCommandClient,
    getCanonicalRevision,
    getCanonicalProject,
    subscribeCanonicalStore,
    setActiveEditorId,
    setComponentCanvasClosed: windows.setComponentCanvasClosed,
    setComponentCanvasMinimized: windows.setComponentCanvasMinimized,
    setFileMenuOpen: (open) => toolShell.setOpenMenu(open ? 'file' : null),
    setNotice,
  });

  // Component Canvas master sync, buffer protection & durable deletion lifecycle
  const componentMaster = useComponentMasterLifecycle({
    canonicalStore,
    mainCommandClient,
    componentCommandClient,
    state,
    componentState,
    componentInitialProject,
    isProjectLoaded: fileLifecycle.isProjectLoaded,
    appShellRef,
    focusWindow: windows.focusWindow,
    setActiveEditorId,
    setComponentCanvasClosed: windows.setComponentCanvasClosed,
    setComponentCanvasMinimized: windows.setComponentCanvasMinimized,
    setInspectorVisible: windows.setInspectorVisible,
    setComponentRackOpen: windows.setComponentRackOpen,
    closePagesRack: toolShell.closePagesRack,
    closeComponentRack: toolShell.closeComponentRack,
    onCenterComponentCanvas: windows.centerComponentCanvasView,
    onOpenAnimationWorkspace: windows.openAnimationWorkspace,
    onCloseAnimationWorkspace: windows.closeAnimationWorkspace,
    setNotice,
  });
  editingComponentIdRef.current = componentMaster.editingComponentId;
  resetEditingComponentRef.current = () => componentMaster.setEditingComponentId(null);

  // Derived active workspace context
  const isHydrating = !fileLifecycle.isProjectLoaded || !componentMaster.componentReady;
  const pages = state.project.pages;
  const activePageId = state.project.activePageId;
  const activePage = getActivePage(state.project);
  const prototypeScopeKind = activeEditorId === 'component' && componentMaster.editingComponent ? 'component' as const : 'page' as const;
  const prototypeScopeOwnerId = prototypeScopeKind === 'component' ? componentMaster.editingComponent!.id : activePage.id;
  const activePrototypeScopeId = `${prototypeScopeKind}:${prototypeScopeOwnerId}`;
  const prototypeCanvasVisible = prototypeVisibilityByScope[activePrototypeScopeId] ?? false;
  const activePrototypeUiMemory = prototypeUiMemoryByScope[activePrototypeScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const updatePrototypeScopeUiMemory = useCallback((
    scopeId: string,
    patch: Partial<PrototypeScopeUiMemory>,
  ) => {
    setPrototypeUiMemoryByScope((current) => ({
      ...current,
      [scopeId]: { ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY, ...current[scopeId], ...patch },
    }));
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('folio.prototype-canvas.editor-memory.v1', JSON.stringify(prototypeUiMemoryByScope));
    } catch {
      // Editor-only scoped preview/mode state is best-effort and is never serialized into the project.
    }
  }, [prototypeUiMemoryByScope]);
  const projectApplications = getProjectApplications(state.project);
  useEffect(() => {
    try {
      localStorage.setItem('folio.prototype-canvas.visibility.v1', JSON.stringify(prototypeVisibilityByScope));
    } catch {
      // Per-scope panel visibility is editor UI memory, not project data.
    }
  }, [prototypeVisibilityByScope]);
  const togglePrototypeCanvas = useCallback(() => {
    setPrototypeVisibilityByScope((current) => ({
      ...current,
      [activePrototypeScopeId]: !(current[activePrototypeScopeId] ?? false),
    }));
  }, [activePrototypeScopeId]);
  const activeApplication = getActiveApplication(state.project);
  const ownedComponents = state.project.components;
  const focusedEditor = getActiveEditorContext(activeEditorId, state, componentState);
  const focusedDocument = focusedEditor.document;
  const focusedPage = activeEditorId === 'main' ? activePage : null;
  const layerContextName = focusedPage?.name ?? componentMaster.editingComponent?.name ?? componentDocument.name;
  const layerContextLabel = focusedPage ? `EDITING: ${focusedPage.name}` : `COMPONENT: ${layerContextName}`;
  const layerContextTitle = focusedPage
    ? `Editing page ${focusedPage.name} (${focusedPage.route})`
    : `Editing component ${layerContextName}`;
  const selectedNode = focusedEditor.selectedNode;
  const selectedNodes = focusedEditor.selectedNodes;
  const selectedInstance = selectedNode?.type === 'component-instance' ? selectedNode : null;
  const selectedInstanceComponent = selectedInstance
    ? state.project.components.find((component) => component.id === selectedInstance.componentId) ?? null
    : null;
  const instanceOverrideTargets = selectedInstanceComponent
    ? getComponentOverrideTargets(selectedInstanceComponent)
    : null;
  const focusedCommandClient = getCommandClient(activeEditorId);

  // Layers panel controller
  const layers = useLayerPanelController({
    activeEditorId,
    state,
    componentState,
    activeDocument,
    componentDocument,
    focusedDocument,
    focusedSelectedNodeIds: focusedEditor.state.selectedNodeIds,
    focusedCommandClient,
    getCommandClient,
    selectionSourceRef,
    setActiveEditorId,
    setInspectorVisible: windows.setInspectorVisible,
    setNotice,
  });

  // Dialogs & global chrome side effects
  const dismissPopoversForDialog = useCallback(() => {
    toolShell.setOpenMenu(null);
    toolShell.setToolRackOpen(null);
    layers.setLayerContextMenu(null);
  }, [toolShell.setOpenMenu, toolShell.setToolRackOpen, layers.setLayerContextMenu]);

  const handleAfterNewProjectReset = useCallback(() => {
    toolShell.setCodeWorkspaceOpen(false);
    toolShell.setMotionExportOpen(false);
    setPageRigModeActive(false);
    setMainRigPosesByRigId({});
    setComponentRigPosesByRigId({});
    setProjectNameEditingRef.current(false);
    windows.closeAnimationWorkspace();
    windows.openMainCanvas();
  }, [toolShell.setCodeWorkspaceOpen, toolShell.setMotionExportOpen, windows]);

  const dialogs = useWorkspaceDialogs({
    isHydrating,
    onDismissPopovers: dismissPopoversForDialog,
    onCreateNewProject: fileLifecycle.createNewProject,
    onAfterNewProjectReset: handleAfterNewProjectReset,
  });

  useWorkspaceChromeEffects({
    notice,
    setNotice,
    openMenu: toolShell.openMenu,
    setOpenMenu: toolShell.setOpenMenu,
    menuBarRef: toolShell.menuBarRef,
    toolRackOpen: toolShell.toolRackOpen,
    setToolRackOpen: toolShell.setToolRackOpen,
    toolRailRef: toolShell.toolRailRef,
    recoverWindow: windows.recoverWindow,
    clampCurrentPanelWidths: panelResize.clampCurrentPanelWidths,
    shortcutsModalOpen: dialogs.shortcutsModalOpen,
    shortcutsMountTick: dialogs.shortcutsMountTick,
    componentDeletionDialogOpen: componentMaster.componentDeletionDialogOpen,
    appShellRef,
    shortcutsModalHostRef: dialogs.shortcutsModalHostRef,
    shortcutsDialogRef: dialogs.shortcutsDialogRef,
    shortcutsFocusReturnRef: dialogs.shortcutsFocusReturnRef,
    closeShortcutsModal: dialogs.closeShortcutsModal,
    newProjectDialogOpen: dialogs.newProjectDialogOpen,
    newProjectBusy: dialogs.newProjectBusyMode !== null,
    newProjectModalHostRef: dialogs.newProjectModalHostRef,
    newProjectDialogRef: dialogs.newProjectDialogRef,
    newProjectFocusReturnRef: dialogs.newProjectFocusReturnRef,
    closeNewProjectDialog: dialogs.closeNewProjectDialog,
  });

  const [nodeLogicOwnerContext, setNodeLogicOwnerContext] = useState<NodeLogicOwnerContext>(() => ({
    scope: 'page',
    pageId: activePageId,
  }));

  // Keep Node Logic owner context valid when switching pages, opening another master, or deleting components
  useEffect(() => {
    if (nodeLogicOwnerContext.scope === 'component') {
      const stillExists = state.project.components.some(
        (comp) => comp.id === nodeLogicOwnerContext.componentId,
      );
      if (!stillExists) {
        setNodeLogicOwnerContext({ scope: 'page', pageId: activePageId });
      }
      return;
    }
    if (nodeLogicOwnerContext.scope === 'page' && nodeLogicOwnerContext.pageId !== activePageId) {
      setNodeLogicOwnerContext({ scope: 'page', pageId: activePageId });
    }
  }, [nodeLogicOwnerContext, state.project.components, activePageId]);

  // When switching to another Component Master while editing component logic, keep owner context synced
  useEffect(() => {
    if (
      activeEditorId === 'component'
      && componentMaster.editingComponentId
      && nodeLogicOwnerContext.scope === 'component'
      && nodeLogicOwnerContext.componentId !== componentMaster.editingComponentId
    ) {
      setNodeLogicOwnerContext({
        scope: 'component',
        componentId: componentMaster.editingComponentId,
      });
    }
  }, [activeEditorId, componentMaster.editingComponentId, nodeLogicOwnerContext]);

  const openNodeLogicForContext = useCallback(
    (explicitOwner?: NodeLogicOwnerContext) => {
      const resolvedOwner: NodeLogicOwnerContext =
        explicitOwner
        ?? (activeEditorId === 'component' && componentMaster.editingComponent
          ? { scope: 'component', componentId: componentMaster.editingComponent.id }
          : { scope: 'page', pageId: activePageId });
      toolShell.setToolRackOpen(null);
      setNodeLogicOwnerContext(resolvedOwner);
      windows.openNodeLogic({ preserveEditor: resolvedOwner.scope === 'component' });
    },
    [activeEditorId, componentMaster.editingComponent, activePageId, windows, toolShell.setToolRackOpen],
  );

  const mergedWorkspaceAssets = useMemo(
    () => mergeProjectAssets(state.project.assets, componentState.project.assets),
    [state.project.assets, componentState.project.assets],
  );

  // Studio feature controllers
  const quickInteractions = useQuickInteractionActions({
    project: state.project,
    mainCommandClient,
    openNodeLogic: openNodeLogicForContext,
    setNotice,
  });

  const selectionActions = useSelectionAndVectorActions({
    activeEditorId, isHydrating, state, componentState, selectedNode, selectedNodes,
    editingComponentId: componentMaster.editingComponentId, toolOptions: toolShell.toolOptions,
    onUpdateToolOptions: toolShell.updateToolOptions, focusedCommandClient, getCommandClient,
    selectionSourceRef, clipboardRef, setWorkspaceToolId: toolShell.setWorkspaceToolId,
    setInspectorVisible: windows.setInspectorVisible, setNotice, openNodeLogic: openNodeLogicForContext,
  });
  const activeStudioActions = selectionActions.createStudioActionsForTarget(activeEditorId);

  const pageActions = usePageAndTemplateActions({
    project: state.project,
    activePageId,
    activeEditorId,
    editingComponentId: componentMaster.editingComponentId,
    mainSelectedNodeIds: state.selectedNodeIds,
    activeDocument,
    focusedDocument,
    isHydrating,
    mainCommandClient,
    focusedCommandClient,
    setActiveEditorId,
    setWorkspaceTools: toolShell.setWorkspaceTools,
    setToolRackOpen: toolShell.setToolRackOpen,
    setInspectorVisible: windows.setInspectorVisible,
    setComponentRackOpen: windows.setComponentRackOpen,
    openMainCanvas: windows.openMainCanvas,
    closePagesRack: toolShell.closePagesRack,
    setNotice,
  });

  const {
    handleInsertImageFiles,
    handleReplaceImageFile,
    handleUploadMediaAsset,
    handleImportFontFiles,
  } = useMediaAndFontsLifecycle({
    project: state.project,
    activeEditorId,
    isHydrating,
    canonicalStore,
    componentStore,
    mainCommandClient,
    componentCommandClient,
    selectionSourceRef,
    setInspectorVisible: windows.setInspectorVisible,
    setNotice,
  });

  useWorkspaceShortcuts({
    activeEditorId: effectiveToolEditorId,
    workspaceToolMode,
    hasSelectedBoneRef,
    editingComponentId: componentMaster.editingComponentId, state, componentState, isHydrating,
    componentDeletionDialogOpen: componentMaster.componentDeletionDialogOpen,
    shortcutsModalOpen: dialogs.shortcutsModalOpen, newProjectDialogOpen: dialogs.newProjectDialogOpen,
    diagnosticsModalOpen: dialogs.diagnosticsModalOpen, projectLibraryOpen: dialogs.projectLibraryOpen,
    templateStudioOpen: dialogs.templateStudioOpen,
    motionExportOpen: toolShell.motionExportOpen, selectionSourceRef, clipboardRef, getCommandClient,
    openShortcutsModal: dialogs.openShortcutsModal,
    copySelection: selectionActions.copySelection, cutSelection: selectionActions.cutSelection,
    pasteSelection: selectionActions.pasteSelection, duplicateSelection: selectionActions.duplicateSelection,
    chooseCanvasTool: (toolId, target) => {
      if (toolId === 'bone-ik' && !canUseIkToolRef.current) {
        setNotice('Select a bone in a valid rig to enable IK.');
        return;
      }
      toolShell.chooseCanvasTool(toolId, target);
    },
    setNotice,
    onZoomStep: (target, action) => chromeActionsRef.current?.stepWorkspaceZoom(target, action),
    onArrangeOrder: (target, action) => selectionActions.handleArrangeOrder(target, action),
    onToggleSelectedProperty: (target, property) => {
      const primaryId = (target === 'main' ? state : componentState).selectedNodeIds[0];
      if (primaryId) layers.toggleLayerPropertyFromRow(primaryId, property);
    },
    onBeginLayerRename: (nodeId) => { if (!windows.layersVisible) windows.setLayersVisible(true); layers.beginLayerRename(nodeId); },
    onDeleteSelectedBone: () => deleteSelectedBoneRef.current?.(),
    onToggleFocusCanvas: () => chromeActionsRef.current?.toggleFocusCanvas(),
    onToggleStudioPanel: (panel) => chromeActionsRef.current?.toggleStudioPanel(panel),
  });

  const designSystem = useDesignSystemActions({
    project: state.project,
    focusedDocument,
    selectedNode,
    mainCommandClient,
    focusedCommandClient,
    componentCommandClient,
    setNotice,
    onMasterMetadataUpdated: componentMaster.acknowledgeMasterMetadataUpdate,
  });
  activeBreakpointRef.current = designSystem.activeBreakpoint;

  // Derived tool executors, safe layer deletion & menu/context action builders
  const {
    mainToolOperationExecutor,
    componentToolOperationExecutor,
    deleteLayersSafely,
    globalMenuActions,
    mainCanvasContextMenuExtras,
    componentCanvasContextMenuExtras,
  } = useWorkspaceDerivedActions({
    project: state.project,
    activePage,
    activeDocument,
    componentDocument,
    focusedDocument,
    activeEditorId,
    activeCanvasToolId: toolShell.activeCanvasToolId,
    mainSelectedNodeIds: state.selectedNodeIds,
    componentSelectedNodeIds: componentState.selectedNodeIds,
    focusedSelectedNodeIds: focusedEditor.state.selectedNodeIds,
    focusedSelectedNodes: focusedEditor.selectedNodes,
    canUndo: focusedEditor.state.past.length > 0,
    canRedo: focusedEditor.state.future.length > 0,
    hasClipboard: clipboardRef.current !== null,
    isHydrating,
    designTokens: designSystem.designTokens,
    mainCommandClient,
    componentCommandClient,
    focusedCommandClient,
    getCommandClient,
    selectionSourceRef,
    windows,
    layers,
    selectionActions,
    pageActions,
    componentMaster,
    chooseCanvasTool: toolShell.chooseCanvasTool,
    applySampledColorOption: toolShell.applySampledColorOption,
    onUpdateDesignTokens: designSystem.updateDesignTokens,
    setNotice,
  });

  const clearTransientRigPoses = useCallback(
    (scope: EditorTarget, filter?: { rigId?: string; boneId?: string }) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      setter((prev) => {
        if (!filter || (!filter.rigId && !filter.boneId)) {
          return Object.keys(prev).length === 0 ? prev : {};
        }
        const { rigId, boneId } = filter;
        if (rigId && !boneId) {
          if (!(rigId in prev)) return prev;
          const next = { ...prev };
          delete next[rigId];
          return next;
        }
        if (rigId && boneId) {
          const rigPoses = prev[rigId];
          if (!rigPoses || !(boneId in rigPoses)) return prev;
          const nextRigPoses = { ...rigPoses };
          delete nextRigPoses[boneId];
          const next = { ...prev };
          if (Object.keys(nextRigPoses).length === 0) {
            delete next[rigId];
          } else {
            next[rigId] = nextRigPoses;
          }
          return next;
        }
        return prev;
      });
    },
    [],
  );

  // Motion Timeline, Auto-Key bridge & Path Studio canvas bridge
  const {
    activeMotionPage,
    motionExportProject,
    motion,
    stateMachine,
    inspectorSelectedNode,
    inspectorSelectedNodes,
    motionAutoKeyBridge,
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying,
    effectiveMainAnimationTimeMs,
    mainCanvasDocument,
    componentCanvasDocument,
    evaluatedMainRigs,
    evaluatedComponentRigs,
  } = useWorkspaceMotionBridge({
    activeEditorId,
    animationWorkspaceOpen: windows.animationWorkspaceOpen,
    pageRigModeActive,
    editingComponentId: componentMaster.editingComponentId,
    mainProject: state.project,
    componentProject: componentState.project,
    activeDocument,
    componentDocument,
    editingComponentName: componentMaster.editingComponent?.name,
    selectedNode,
    selectedNodes: focusedEditor.selectedNodes,
    selectedNodeIds: focusedEditor.state.selectedNodeIds,
    componentSelectedNodeIds: componentState.selectedNodeIds,
    focusedCommandClient,
    componentCommandClient,
    mainToolOperationExecutor,
    componentToolOperationExecutor,
    onUpdateSelectedFallback: selectionActions.updateSelected,
    onUpdateSelectedStyleFallback: selectionActions.updateSelectedStyle,
    onSampledColorOption: toolShell.applySampledColorOption,
    onCanvasInteraction: () => { selectionSourceRef.current = 'canvas'; },
    onNotice: setNotice,
    mainRigPosesByRigId,
    componentRigPosesByRigId,
    onClearTransientRigPoses: clearTransientRigPoses,
  });

  const rigEditor = useRigEditorController({
    activeEditorId,
    animationWorkspaceOpen: windows.animationWorkspaceOpen,
    editingComponentId: componentMaster.editingComponentId,
    activeCanvasToolId: toolShell.activeCanvasToolId,
    mainDocument: activeDocument,
    componentDocument,
    mainSelectedNodeIds: state.selectedNodeIds,
    componentSelectedNodeIds: componentState.selectedNodeIds,
    mainCommandClient,
    componentCommandClient,
    evaluatedMainRigs: evaluatedMainRigs ?? null,
    evaluatedComponentRigs: evaluatedComponentRigs ?? null,
    pageRigModeActive,
    setPageRigModeActive,
    mainRigPosesByRigId,
    setMainRigPosesByRigId,
    componentRigPosesByRigId,
    setComponentRigPosesByRigId,
    onNotice: setNotice,
  });

  const canUseIkToolRef = useRef(false);
  canUseIkToolRef.current = rigEditor.canUseIkTool;
  hasSelectedBoneRef.current = Boolean(rigEditor.activeRig && rigEditor.activeBone);
  deleteSelectedBoneRef.current =
    rigEditor.activeRig && rigEditor.activeBone
      ? () => rigEditor.deleteBone(rigEditor.activeRig!.id, rigEditor.activeBone!.id)
      : null;

  useEffect(() => {
    if (workspaceToolMode === 'animation' && toolShell.activeCanvasToolId === 'bone-ik' && !rigEditor.canUseIkTool) {
      toolShell.chooseCanvasTool('bone-select', effectiveToolEditorId);
    }
  }, [workspaceToolMode, toolShell.activeCanvasToolId, rigEditor.canUseIkTool, effectiveToolEditorId, toolShell.chooseCanvasTool]);

  const pathStudio = useCanvasPathStudioBridge({ motion, inspectorSelectedNode, setNotice });

  const openComponentAnimationSurface = useCallback(() => {
    if (motion.motionOpen) {
      motion.closeMotion();
    }
    windows.openAnimationWorkspace({
      activateComponentEditor: Boolean(componentMaster.editingComponent),
    });
    if (componentMaster.editingComponent) {
      windows.centerComponentCanvasView(
        componentMaster.editingComponent.document.width,
        componentMaster.editingComponent.document.height,
      );
    }
  }, [motion, windows, componentMaster.editingComponent]);

  const closeComponentAnimationSurface = useCallback(() => {
    motion.pause();
    motion.exitPreview();
    stateMachine.stopLivePlay();
    windows.closeAnimationWorkspace();
  }, [motion, stateMachine, windows]);

  const switchAnimationToComponentDesign = useCallback(() => {
    motion.pause();
    motion.exitPreview();
    stateMachine.stopLivePlay();
    windows.closeAnimationWorkspace({ preserveEditor: true });
    if (componentMaster.editingComponent) {
      componentMaster.openMasterComponent(componentMaster.editingComponent);
    } else {
      windows.openComponentCanvas();
    }
  }, [motion, stateMachine, windows, componentMaster]);

  const chromeActions = useWorkspaceChromeActions({
    projectName: state.project.metadata.name,
    windows,
    tokensRackOpen: designSystem.tokensRackOpen,
    setTokensRackOpen: designSystem.setTokensRackOpen,
    closeTokensRack: designSystem.closeTokensRack,
    closePagesRack: toolShell.closePagesRack,
    closeComponentRack: toolShell.closeComponentRack,
    resetAllPanelWidths: panelResize.resetAllPanelWidths,
    setOpenMenu: toolShell.setOpenMenu,
    setToolRackOpen: toolShell.setToolRackOpen,
    setActiveEditorId,
    setCodeWorkspaceOpen: toolShell.setCodeWorkspaceOpen,
    onResetComponentView: () => windows.centerComponentCanvasView(componentDocument?.width ?? 420, componentDocument?.height ?? 280),
    onOpenNodeLogic: () => openNodeLogicForContext(),
    onOpenAnimationWorkspace: openComponentAnimationSurface,
    onCloseAnimationWorkspace: closeComponentAnimationSurface,
    onCommitProjectName: pageActions.commitProjectName,
    setNotice,
  });
  chromeActionsRef.current = chromeActions;
  setProjectNameEditingRef.current = chromeActions.setProjectNameEditing;

  // Window visibility computation
  const animationWorkspaceCoversDocked = windows.animationWorkspaceOpen && !windows.animationWorkspaceFloating;
  const mainZ = getWindowZIndex(windows.windowOrder, 'main-canvas');
  const componentZ = getWindowZIndex(windows.windowOrder, 'component-canvas');
  const nodeLogicZ = getWindowZIndex(windows.windowOrder, 'node-logic');
  const componentCoversDockedMain = windows.componentCanvasOpen && !windows.componentCanvasFloating
    && !windows.canvasFloating && componentZ > mainZ;
  const nodeLogicCoversDockedMain = windows.nodeLogicOpen && !windows.nodeLogicFloating
    && !windows.canvasFloating && nodeLogicZ > mainZ;
  const mainCanvasVisible = !windows.canvasClosed && !windows.canvasMinimized
    && !componentCoversDockedMain
    && !nodeLogicCoversDockedMain
    && !(animationWorkspaceCoversDocked && !windows.canvasFloating);
  const mainCoversDockedComponent = !windows.canvasClosed && !windows.canvasMinimized
    && !windows.canvasFloating && !windows.componentCanvasFloating && mainZ > componentZ;
  const nodeLogicCoversDockedComponent = windows.nodeLogicOpen && !windows.nodeLogicFloating
    && !windows.componentCanvasFloating
    && nodeLogicZ > componentZ;
  const componentCanvasVisible = !windows.componentCanvasClosed
    && !windows.componentCanvasMinimized
    && !mainCoversDockedComponent
    && !nodeLogicCoversDockedComponent
    && !(animationWorkspaceCoversDocked && !windows.componentCanvasFloating);
  const mainCoversDockedNodeLogic = !windows.canvasClosed && !windows.canvasMinimized
    && !windows.canvasFloating && !windows.nodeLogicFloating && mainZ > nodeLogicZ;
  const componentCoversDockedNodeLogic = windows.componentCanvasOpen && !windows.componentCanvasFloating
    && !windows.nodeLogicFloating && componentZ > nodeLogicZ;
  const nodeLogicVisible = !windows.nodeLogicClosed
    && !windows.nodeLogicMinimized
    && !mainCoversDockedNodeLogic
    && !componentCoversDockedNodeLogic
    && !(animationWorkspaceCoversDocked && !windows.nodeLogicFloating);
  const animationWorkspaceVisible = windows.animationWorkspaceOpen;
  const pendingOpenComponentName = componentMaster.pendingComponentOpenId
    ? (state.project.components.find((item) => item.id === componentMaster.pendingComponentOpenId)?.name ?? 'another master')
    : null;

  const pageLogicRuntime =
    logicRuntimeState &&
    (logicRuntimeState.scope === 'project' ||
      (logicRuntimeState.scope === 'page' &&
        (!logicRuntimeState.targetId || logicRuntimeState.targetId === activePageId)))
      ? logicRuntimeState
      : null;
  const componentLogicRuntime =
    logicRuntimeState &&
    logicRuntimeState.scope === 'component' &&
    componentMaster.editingComponent &&
    componentMaster.editingComponent.id === logicRuntimeState.targetId
      ? logicRuntimeState
      : null;
  const activeLogicRuntime = activeEditorId === 'component' ? componentLogicRuntime : pageLogicRuntime;

  const activePagePrototypeScopeId = `page:${activePage.id}`;
  const componentPrototypeOwner = componentMaster.editingComponent
    ? state.project.components.find((item) => item.id === componentMaster.editingComponent!.id)
    : undefined;
  const activeComponentPrototypeScopeId = componentPrototypeOwner
    ? `component:${componentPrototypeOwner.id}`
    : null;
  const pagePrototypeUiMemory = prototypeUiMemoryByScope[activePagePrototypeScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const componentPrototypeUiMemory = activeComponentPrototypeScopeId
    ? prototypeUiMemoryByScope[activeComponentPrototypeScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY
    : DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const pagePrototypeBaseOverrides = resolvePrototypeStateOverrides(
    activePage.prototypeScope,
    pagePrototypeUiMemory.editPreviewStateId,
  );
  const componentPrototypeBaseOverrides = resolvePrototypeStateOverrides(
    componentPrototypeOwner?.prototypeScope,
    componentPrototypeUiMemory.editPreviewStateId,
  );
  const pageAutoRevealOverrides = Object.fromEntries(
    pagePrototypeUiMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }]),
  ) as Readonly<Record<string, PrototypeNodeOverride>>;
  const componentAutoRevealOverrides = Object.fromEntries(
    componentPrototypeUiMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }]),
  ) as Readonly<Record<string, PrototypeNodeOverride>>;
  const pageCanvasNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>> = {
    ...(pageLogicRuntime?.nodeOverrides ?? {}),
    ...pagePrototypeBaseOverrides,
    ...pageAutoRevealOverrides,
  };
  const componentCanvasNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>> = {
    ...(componentLogicRuntime?.nodeOverrides ?? {}),
    ...componentPrototypeBaseOverrides,
    ...componentAutoRevealOverrides,
  };
  const pageEditingStateName = pagePrototypeUiMemory.mode === 'edit' && pagePrototypeUiMemory.editPreviewStateId
    ? activePage.prototypeScope?.states[pagePrototypeUiMemory.editPreviewStateId]?.name ?? null
    : null;
  const componentEditingStateName = componentPrototypeUiMemory.mode === 'edit' && componentPrototypeUiMemory.editPreviewStateId
    ? componentPrototypeOwner?.prototypeScope?.states[componentPrototypeUiMemory.editPreviewStateId]?.name ?? null
    : null;

  return (
    <div
      ref={appShellRef}
      class={`app-shell ${windows.layersVisible ? '' : 'layers-hidden'} ${windows.inspectorVisible ? '' : 'inspector-hidden'} ${isNodeLogicWorkspaceActive(nodeLogicVisible, windows.activeWindowId) ? 'is-node-logic-active' : ''} ${isHydrating ? 'is-hydrating' : ''} ${panelResize.resizingPanel ? 'is-resizing-panel' : ''}`}
      style={{
        '--layers-panel-width': `${panelResize.panelWidthsRef.current.layers}px`,
        '--inspector-panel-width': `${panelResize.panelWidthsRef.current.inspector}px`,
      } as JSX.CSSProperties}
      data-active-window={windows.activeWindowId}
      aria-busy={isHydrating}
      onMouseLeave={() => {
        if (panelResize.resizingPanelRef.current === null) toolShell.toolbarHintStore.setHint(DEFAULT_TOOLBAR_HINT);
      }}
      onKeyDown={(event) => {
        if (isHydrating) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <MemoGlobalToolbar
        projectName={state.project.metadata.name}
        isHydrating={isHydrating}
        openMenu={toolShell.openMenu}
        menuActions={globalMenuActions}
        menuBarRef={toolShell.menuBarRef}
        projectFileInputRef={toolShell.projectFileInputRef}
        pagesRackToggleRef={toolShell.pagesRackToggleRef}
        componentRackToggleRef={toolShell.componentRackToggleRef}
        tokensRackToggleRef={designSystem.tokensRackToggleRef}
        projectNameEditing={chromeActions.projectNameEditing}
        projectNameDraft={chromeActions.projectNameDraft}
        pagesRackOpen={windows.pagesRackOpen}
        componentRackOpen={windows.componentRackOpen}
        tokensRackOpen={designSystem.tokensRackOpen}
        layersVisible={windows.layersVisible}
        inspectorVisible={windows.inspectorVisible}
        canvasClosed={windows.canvasClosed}
        canvasMinimized={windows.canvasMinimized}
        componentCanvasOpen={windows.componentCanvasOpen}
        componentCanvasClosed={windows.componentCanvasClosed}
        componentCanvasMinimized={windows.componentCanvasMinimized}
        nodeLogicOpen={windows.nodeLogicOpen}
        nodeLogicClosed={windows.nodeLogicClosed}
        nodeLogicMinimized={windows.nodeLogicMinimized}
        codeWorkspaceOpen={toolShell.codeWorkspaceOpen}
        animationWorkspaceOpen={windows.animationWorkspaceOpen}
        shortcutsModalOpen={dialogs.shortcutsModalOpen}
        projectLibraryOpen={dialogs.projectLibraryOpen}
        templateStudioOpen={dialogs.templateStudioOpen}
        toolbarHintStore={toolShell.toolbarHintStore}
        onToggleMenu={(menu) => { toolShell.setOpenMenu((current) => (current === menu ? null : menu)); toolShell.setToolRackOpen(null); }}
        onCloseMenus={() => toolShell.setOpenMenu(null)}
        onRequestNewProject={dialogs.openNewProjectDialog}
        onOpenProjectPicker={() => { if (isHydrating) return; toolShell.setOpenMenu(null); toolShell.projectFileInputRef.current?.click(); }}
        onProjectFileSelected={fileLifecycle.handleProjectFileSelected}
        onExportCurrentProject={() => { void fileLifecycle.exportCurrentProject(isHydrating); }}
        onExportCurrentProjectArchive={() => { void fileLifecycle.exportCurrentProjectArchive(isHydrating); }}
        onOpenProjectLibrary={dialogs.openProjectLibrary}
        onOpenSaveAsTemplate={dialogs.openSaveAsTemplate}
        onOpenAdminTemplateLibrary={dialogs.openAdminTemplateLibrary}
        onExportActiveCanvasSvg={() => { void fileLifecycle.exportActiveCanvasSvg(isHydrating); }}
        onExportActiveCanvasPng={() => { void fileLifecycle.exportActiveCanvasPng(isHydrating); }}
        onOpenMotionExport={() => toolShell.setMotionExportOpen(true)}
        onResetWindowLayout={chromeActions.resetWindowLayout}
        onOpenShortcutsModal={dialogs.openShortcutsModal}
        onOpenDiagnosticsModal={() => dialogs.setDiagnosticsModalOpen(true)}
        onStartProjectRename={chromeActions.startProjectRename}
        onProjectNameDraftChange={chromeActions.setProjectNameDraft}
        onCommitProjectRename={chromeActions.commitProjectRename}
        onCancelProjectRename={chromeActions.cancelProjectRename}
        onTogglePagesRack={chromeActions.togglePagesRack}
        onToggleComponentRack={chromeActions.toggleComponentRack}
        onToggleTokensRack={chromeActions.toggleTokensRack}
        onToggleLayersVisible={() => windows.setLayersVisible((value) => !value)}
        onToggleInspectorVisible={() => windows.setInspectorVisible((value) => !value)}
        onToggleMainCanvas={chromeActions.toggleMainCanvas}
        onToggleComponentCanvas={chromeActions.toggleComponentCanvas}
        onToggleNodeLogic={chromeActions.toggleNodeLogic}
        onToggleCodeWorkspace={() => toolShell.setCodeWorkspaceOpen((open) => { if (!open) setActiveEditorId('main'); return !open; })}
        onToggleAnimationWorkspace={chromeActions.toggleAnimationWorkspace}
        onEnterFullscreen={chromeActions.enterFullscreen}
        onUpdateToolbarHint={toolShell.updateToolbarHint}
      />

      <WorkspacePreferencesRecoveryBanner
        status={windows.initialWorkspacePreferences.status}
        reviewRequired={windows.workspacePreferencesReviewRequired}
        onApprove={windows.approveWorkspacePreferencesReview}
      />

      {shouldShowGlobalToolRail(nodeLogicVisible, windows.activeWindowId) && <ToolRail
        toolRailRef={toolShell.toolRailRef}
        activeEditorId={effectiveToolEditorId}
        workspaceMode={workspaceToolMode}
        activeCanvasToolId={toolShell.activeCanvasToolId}
        toolGroups={toolShell.activeToolGroups}
        resolveTool={getStudioToolMetadata}
        toolRackOpen={toolShell.toolRackOpen}
        canUndo={focusedEditor.state.past.length > 0}
        canRedo={focusedEditor.state.future.length > 0}
        disabledToolIds={rigEditor.disabledAnimationToolIds}
        disabledToolReasons={rigEditor.disabledAnimationToolReasons}
        projectComponents={state.project.components}
        projectAssets={mergedWorkspaceAssets}
        designTokens={designSystem.designTokens}
        colorSwatch={{
          fillColor: toolShell.toolOptions.fillColor,
          strokeColor: toolShell.toolOptions.strokeColor,
          strokeWidth: toolShell.toolOptions.strokeWidth,
          onChangeFill: (color) => activeStudioActions.onApplySwatch(color, 'fill'),
          onChangeStroke: (color) => activeStudioActions.onApplySwatch(color, 'stroke'),
          onSwap: activeStudioActions.onSwapFillAndStroke,
          onResetDefault: activeStudioActions.onResetDefaultColors,
        }}
        onCloseTopMenus={() => toolShell.setOpenMenu(null)}
        onToggleToolRack={toolShell.setToolRackOpen}
        onChooseTool={(toolId) => {
          if (toolId === 'bone-ik' && !rigEditor.canUseIkTool) {
            setNotice('Select a bone in a valid rig to enable IK.');
            return;
          }
          toolShell.chooseCanvasTool(toolId, effectiveToolEditorId);
        }}
        onApplyTemplate={pageActions.applyTemplatePackage}
        onOpenCreateTemplate={dialogs.openSaveAsTemplate}
        onOpenManageTemplates={dialogs.openAdminTemplateLibrary}
        onUndo={() => focusedCommandClient.undo()}
        onRedo={() => focusedCommandClient.redo()}
        onUpdateToolbarHint={toolShell.updateToolbarHint}
      />}

      <LayersPanel
        visible={windows.layersVisible}
        width={panelResize.panelWidths.layers}
        isResizing={panelResize.resizingPanel === 'layers'}
        resizeHandleRef={panelResize.layersResizeHandleRef}
        nodeLogicSidebarActive={windows.activeSidebarTab === 'node-logic'}
        nodeLogicSidebarPortalRef={nodeLogicLeftSidebarPortalRef}
        activeEditorId={activeEditorId}
        focusedPageId={focusedPage?.id ?? undefined}
        layerContextLabel={layerContextLabel}
        layerContextTitle={layerContextTitle}
        layerSourceNodes={layers.layerSourceNodes}
        layerRows={layers.layerRows}
        layerEffectiveStates={layers.layerEffectiveStates}
        selectedNodeIds={focusedEditor.state.selectedNodeIds}
        collapsedLayerIds={layers.activeCollapsedLayers ?? []}
        layerDropTarget={layers.layerDropTarget}
        layerRename={layers.layerRename}
        layerRenameInputRef={layers.layerRenameInputRef}
        layerColorPickerKey={layers.layerColorPickerKey}
        searchQuery={layers.layerSearchQuery}
        isSearchActive={layers.isSearchActive}
        searchMatchedIds={layers.searchMatchedIds}
        searchMatchCount={layers.searchMatchCount}
        onSearchQueryChange={layers.setLayerSearchQuery}
        onStartResize={panelResize.startPanelResize}
        onResizeDoubleClick={panelResize.handlePanelResizeDoubleClick}
        onResizeKeyDown={panelResize.handlePanelResizeKeyDown}
        onHoverHint={() => toolShell.updateToolbarHint(
          'LAYERS',
          'Each Layer is one object. Drag an object that is off Canvas to restore it; an object already on Canvas cannot be duplicated by dragging.',
          ['CTRL/CMD + M: MASK', 'CTRL/CMD + SHIFT + M: UNMASK'],
        )}
        onSelectLayer={(nodeId, modifiers) => {
          layers.selectLayerFromPanel(nodeId, modifiers);
          const hiddenIds = collectHiddenLayerAncestors(focusedDocument.nodes, nodeId);
          updatePrototypeScopeUiMemory(activePrototypeScopeId, { autoRevealNodeIds: hiddenIds });
        }}
        onOpenContextMenu={layers.openLayerContextMenu}
        onStartDrag={layers.startLayerDrag}
        onDragOver={layers.updateLayerDropTarget}
        onDrop={layers.dropLayer}
        onDragEnd={layers.endLayerDrag}
        onDragLeave={layers.clearLayerDropTarget}
        onToggleCollapsed={layers.toggleLayerCollapsed}
        onBeginBatchRename={layers.beginBatchRenameSelected}
        onUpdateRenameDraft={layers.updateLayerRenameDraft}
        onFinishRename={layers.finishLayerRename}
        onToggleColorPicker={layers.toggleLayerColorPicker}
        onToggleLayerProperty={layers.toggleLayerPropertyFromRow}
        components={state.project.components}
        onUnpackComponentInstance={(nodeId) => selectionActions.unpackComponentInstance(activeEditorId, nodeId)}
        canPaste={clipboardRef.current !== null}
        onPasteLayers={() => selectionActions.pasteSelection(activeEditorId)}
        onSelectAllLayers={() => focusedCommandClient.selectNodes(focusedDocument.nodes.map((node) => node.id), 'Select all layers')}
        onQuickAddLayer={(kind) => pageActions.addNode(kind)}
        rigPanel={{
          available: rigEditor.rigPanelAvailable,
          activeTab: rigEditor.leftPanelTab,
          onChangeTab: rigEditor.setLeftPanelTab,
          rigCount: rigEditor.activeRigs.length,
          boneHierarchyProps: {
            rigs: rigEditor.activeRigs,
            activeRig: rigEditor.activeRig,
            selectedBoneId: rigEditor.activeSelectedBoneId,
            canvasNodes: rigEditor.activeDocument.nodes,
            selectedNodeIds: rigEditor.activeSelectedNodeIds,
            activePosesByRigId: rigEditor.activePosesByRigId,
            onSelectRigAndBone: (rigId, boneId) => rigEditor.selectRigAndBone(rigId, boneId),
            onCreateNewRig: () => rigEditor.createNewRig(),
            onDeleteRig: (rigId) => rigEditor.deleteRig(rigId),
            onAddChildBone: (rigId, parentBoneId) => rigEditor.addChildBone(rigId, parentBoneId),
            onAddSiblingBone: (rigId, refBoneId) => rigEditor.addSiblingBone(rigId, refBoneId),
            onRenameBone: (rigId, boneId, name) =>
              rigEditor.updateBoneProps(rigId, boneId, { name }, `Rename bone to "${name}"`),
            onReparentBone: (rigId, boneId, nextParentId) =>
              rigEditor.reparentBone(rigId, boneId, nextParentId),
            onDeleteBone: (rigId, boneId, strategy) =>
              rigEditor.deleteBone(rigId, boneId, strategy),
            onBindNode: (rigId, boneId, nodeId) => rigEditor.bindNode(rigId, boneId, nodeId),
            onUnbindNode: (rigId, nodeId) => rigEditor.unbindNode(rigId, nodeId),
            onResetRigPose: (rigId) => rigEditor.resetRigPose(rigId),
          },
        }}
      />

      <MainCanvasWindow
        visible={mainCanvasVisible}
        minimized={windows.canvasMinimized}
        closed={windows.canvasClosed}
        floating={windows.canvasFloating}
        position={windows.canvasPosition}
        size={windows.canvasSize}
        zIndex={getWindowZIndex(windows.windowOrder, 'main-canvas')}
        document={mainCanvasDocument}
        components={state.project.components}
        designTokens={designSystem.designTokens}
        assets={state.project.assets}
        activeBreakpoint={designSystem.activeBreakpoint}
        onChangeBreakpoint={designSystem.setActiveBreakpoint}
        selectedNodeIds={state.selectedNodeIds}
        selectedNodes={activeDocument.nodes.filter((node) => state.selectedNodeIds.includes(node.id))}
        toolId={pageRigModeActive ? toolShell.animationTools.main : toolShell.workspaceTools.main}
        toolOptions={toolShell.toolOptions}
        zoom={windows.zoom}
        pan={windows.mainView.pan}
        canUndo={focusedEditor.state.past.length > 0}
        canRedo={focusedEditor.state.future.length > 0}
        onPositionChange={windows.setCanvasPosition}
        onSizeChange={windows.setCanvasSize}
        onFocus={() => { windows.focusWindow('main-canvas'); setActiveEditorId('main'); selectionSourceRef.current = 'canvas'; updatePrototypeScopeUiMemory(activePagePrototypeScopeId, { autoRevealNodeIds: [] }); }}
        onFocusMinimized={() => { windows.focusWindow('main-canvas'); setActiveEditorId('main'); }}
        onHoverHint={() => toolShell.updateToolbarHint('CANVAS', 'Scroll to pan vertically; Shift + scroll to pan horizontally; Ctrl/Cmd + scroll to zoom at pointer.', ['SCROLL: PAN Y', 'SHIFT + SCROLL: PAN X', 'CTRL/CMD + SCROLL: ZOOM'])}
        onAlign={(alignment) => selectionActions.alignSelection(alignment, 'main')}
        onDistribute={(axis) => selectionActions.distributeSelection(axis, 'main')}
        onUndo={() => focusedCommandClient.undo()}
        onRedo={() => focusedCommandClient.redo()}
        onZoomChange={windows.setZoom}
        onResetView={windows.resetMainView}
        onMinimize={() => windows.setCanvasMinimized(true)}
        onRestore={() => windows.setCanvasMinimized(false)}
        onToggleFloating={() => windows.setCanvasWindowMode(windows.canvasFloating ? 'docked' : 'floating')}
        onClose={() => { windows.setCanvasClosed(true); windows.setCanvasMinimized(false); windows.setCanvasWindowMode('docked'); }}
        onCloseMinimized={() => { windows.setCanvasClosed(true); windows.setCanvasMinimized(false); }}
        onChangeToolOptions={toolShell.updateToolOptions}
        onPathfinder={(op) => selectionActions.handlePathfinder('main', op)}
        onConvertToPath={() => selectionActions.handleConvertToPath('main')}
        onFlip={(axis) => selectionActions.handleFlipSelection('main', axis)}
        onRotate90={() => selectionActions.handleRotate90('main')}
        onSimplifyPath={() => selectionActions.handleSimplifyPath('main')}
        onTogglePathClosed={() => selectionActions.handleTogglePathClosed('main')}
        onSelectTool={(nextTool) => toolShell.chooseCanvasTool(nextTool, 'main')}
        onToolOperation={(operation) => motionAutoKeyBridge.executeMainToolOperations([operation])}
        onToolOperationBatch={(operations) => motionAutoKeyBridge.executeMainToolOperations(operations)}
        onLayerDrop={(nodeIds) => layers.dropLayersOnCanvas(nodeIds, 'main')}
        onDropImageFiles={(files, point) => { void handleInsertImageFiles(files, 'main', point); }}
        onChangeBackground={(background) => { mainCommandClient.setDocumentBackground(background); }}
        onUpdateDocumentHeight={(patch, options) => {
          mainCommandClient.setDocumentHeightConfig(
            { ...patch, ...(options?.coalesceKey ? { coalesceKey: options.coalesceKey } : {}) },
            options?.description,
          );
        }}
        onCommitDocumentHeight={() => {
          mainCommandClient.commitEdit();
        }}
        animationTimeMs={effectiveMainAnimationTimeMs}
        hasAnimatedComponents={hasAnimatedComponentsOnMain}
        componentAnimPlaying={componentAnimPlaying}
        onToggleComponentAnimPlaying={toggleComponentAnimPlaying}
        studioActions={selectionActions.createStudioActionsForTarget('main')}
        canvasContextMenuExtras={mainCanvasContextMenuExtras}
        motionPaths={activeEditorId === 'main' ? pathStudio.activeCanvasMotionPaths : undefined}
        motionPathSpacingDotsByNodeId={activeEditorId === 'main' ? pathStudio.motionPathSpacingDotsByNodeId : undefined}
        selectedMotionPathPoint={activeEditorId === 'main' ? pathStudio.selectedMotionPathPoint : null}
        onSelectMotionPathPoint={pathStudio.setSelectedMotionPathPoint}
        onUpdateMotionPath={activeEditorId === 'main' ? pathStudio.handleUpdateCanvasMotionPath : undefined}
        showMorphCorrespondence={false}
        morphCorrespondenceMetaByNodeId={activeEditorId === 'main' ? pathStudio.morphCorrespondenceMetaByNodeId : undefined}
        onPickMorphStartVertex={undefined}
        nodeOverrides={pageCanvasNodeOverrides}
        prototypeMode={pagePrototypeUiMemory.mode}
        editingStateLabel={pageEditingStateName}
        onPrototypeModeChange={(mode) => updatePrototypeScopeUiMemory(activePagePrototypeScopeId, { mode })}
        onResetPrototypePreview={() => updatePrototypeScopeUiMemory(activePagePrototypeScopeId, { editPreviewStateId: null })}
        instanceRigPosesByPath={rigEditor.instanceRigPosesByPath}
        rigEditor={rigEditor.mainCanvasRigEditorProps}
        pageRigModeActive={pageRigModeActive}
        onTogglePageRigMode={rigEditor.togglePageRigMode}
        {...buildMainPageRigDockProps({
          pageRigModeActive,
          rigs: activeDocument.rigs,
          selectedRigId: rigEditor.mainCanvasRigEditorProps.selectedRigId,
          selectedBoneId: rigEditor.mainCanvasRigEditorProps.selectedBoneId,
          activePosesByRigId: mainRigPosesByRigId,
          motion,
          stateMachine,
          onSelectRigAndBone: (rigId, boneId) => rigEditor.selectRigAndBone(rigId, boneId, 'main'),
          onCreateNewRig: () => rigEditor.createNewRig('main'),
          onFocusStudio: () => {
            windows.focusWindow('main-canvas');
            setActiveEditorId('main');
          },
        })}
      />

      <WorkspaceSecondaryWindowsHost
        project={state.project}
        activePageId={activePageId}
        activeEditorId={activeEditorId}
        componentAssets={mergedWorkspaceAssets}
        nodeLogicOwnerContext={nodeLogicOwnerContext}
        onNodeLogicOwnerContextChange={setNodeLogicOwnerContext}
        onOpenNodeLogicOwner={(owner) => {
          if (owner.scope === 'component') {
            const comp = state.project.components.find((c) => c.id === owner.componentId);
            if (comp) {
              componentMaster.openMasterComponent(comp);
              setNotice(`Opened Component Master “${comp.name}”.`);
            } else {
              setNotice('Owning component was not found.');
            }
            return;
          }
          if (owner.scope === 'page') {
            const targetPage = state.project.pages.find((p) => p.id === owner.pageId);
            if (targetPage && targetPage.id !== activePageId) {
              pageActions.switchPage(targetPage);
            }
            windows.openMainCanvas();
            if (targetPage) setNotice(`Opened Page “${targetPage.name}”.`);
            return;
          }
          windows.openMainCanvas();
        }}
        componentProject={componentState.project}
        componentPage={getActivePage(componentState.project)}
        componentDocument={componentDocument}
        componentCanvasDocument={componentCanvasDocument}
        componentSelectedNodeIds={componentState.selectedNodeIds}
        componentCanUndo={componentState.past.length > 0}
        componentCanRedo={componentState.future.length > 0}
        componentCanvasVisible={componentCanvasVisible}
        prototypeCanvasVisible={prototypeCanvasVisible}
        onTogglePrototypeCanvas={togglePrototypeCanvas}
        nodeLogicVisible={nodeLogicVisible}
        nodeLogicLeftSidebarPortalRef={nodeLogicLeftSidebarPortalRef}
        nodeLogicRightSidebarPortalRef={nodeLogicRightSidebarPortalRef}
        animationWorkspaceVisible={animationWorkspaceVisible}
        pendingOpenComponentName={pendingOpenComponentName}
        mainCommandClient={mainCommandClient}
        componentCommandClient={componentCommandClient}
        selectionSourceRef={selectionSourceRef}
        windows={windows}
        toolShell={toolShell}
        designSystem={designSystem}
        layers={layers}
        selectionActions={selectionActions}
        componentMaster={componentMaster}
        quickInteractions={quickInteractions}
        motion={motion}
        stateMachine={stateMachine}
        motionAutoKeyBridge={motionAutoKeyBridge}
        pathStudio={pathStudio}
        componentCanvasContextMenuExtras={componentCanvasContextMenuExtras}
        onSetActiveEditorId={setActiveEditorId}
        onInsertImageFiles={handleInsertImageFiles}
        onOpenAnimationWorkspace={openComponentAnimationSurface}
        onSwitchToComponentDesign={switchAnimationToComponentDesign}
        onOpenComponentRack={() => {
          windows.setComponentRackOpen(true);
          windows.focusWindow('component-rack');
        }}
        onOpenMotionExport={() => toolShell.setMotionExportOpen(true)}
        onNotice={setNotice}
        componentNodeOverrides={componentCanvasNodeOverrides}
        componentPrototypeMode={componentPrototypeUiMemory.mode}
        componentEditingStateLabel={componentEditingStateName}
        onComponentPrototypeModeChange={(mode) => { if (activeComponentPrototypeScopeId) updatePrototypeScopeUiMemory(activeComponentPrototypeScopeId, { mode }); }}
        onResetComponentPrototypePreview={() => { if (activeComponentPrototypeScopeId) updatePrototypeScopeUiMemory(activeComponentPrototypeScopeId, { editPreviewStateId: null }); }}
        onComponentCanvasFocus={() => { if (activeComponentPrototypeScopeId) updatePrototypeScopeUiMemory(activeComponentPrototypeScopeId, { autoRevealNodeIds: [] }); }}
        onSelectPrototypeStatePreview={(scopeId, stateId) => updatePrototypeScopeUiMemory(scopeId, { editPreviewStateId: stateId })}
        onRuntimeSnapshotChange={handleLogicRuntimeSnapshotChange}
        rigEditor={rigEditor}
      />

      <WorkspaceInspectorHost
        project={state.project}
        assets={activeEditorId === 'component' ? mergedWorkspaceAssets : state.project.assets}
        activePageId={activePageId}
        focusedDocument={focusedDocument}
        activeEditorId={activeEditorId}
        inspectorSelectedNode={inspectorSelectedNode}
        inspectorSelectedNodes={inspectorSelectedNodes}
        selectedInstanceComponent={selectedInstanceComponent}
        instanceOverrideTargets={instanceOverrideTargets}
        canRemoveFromCanvas={selectionSourceRef.current !== 'layers'}
        toolOptions={toolShell.toolOptions}
        mainCommandClient={mainCommandClient}
        componentCommandClient={componentCommandClient}
        focusedCommandClient={focusedCommandClient}
        windows={windows}
        panelResize={panelResize}
        nodeLogicSidebarPortalRef={nodeLogicRightSidebarPortalRef}
        designSystem={designSystem}
        selectionActions={selectionActions}
        pageActions={pageActions}
        componentMaster={componentMaster}
        quickInteractions={quickInteractions}
        motion={motion}
        motionAutoKeyBridge={motionAutoKeyBridge}
        pathStudio={pathStudio}
        activeStudioActions={activeStudioActions}
        onChooseTool={toolShell.chooseCanvasTool}
        onUpdateToolOptions={toolShell.updateToolOptions}
        onUpdateToolbarHint={toolShell.updateToolbarHint}
        onInsertImageFiles={handleInsertImageFiles}
        onReplaceImageFile={handleReplaceImageFile}
        onUploadMediaAsset={handleUploadMediaAsset}
        onImportFontFiles={handleImportFontFiles}
        runtimeNodeOverrides={activeLogicRuntime?.nodeOverrides}
        runtimeExplicitNodeOverrides={activeLogicRuntime?.explicitNodeOverrides}
        rigEditor={rigEditor}
      />

      <PagesRackPanel
        panelRef={toolShell.pagesRackRef} open={windows.pagesRackOpen} pages={pages} activePageId={activePageId}
        applications={projectApplications} activeApplicationId={activeApplication.id}
        onSelectApplication={pageActions.switchApplication} onCreateApplication={pageActions.addApplication}
        pageNameDraft={pageActions.pageNameDraft} onFocus={() => windows.focusWindow('pages')}
        onPageNameDraftChange={pageActions.setPageNameDraft} onAddPage={pageActions.addPage}
        onSwitchPage={pageActions.switchPage} onClose={toolShell.closePagesRack} onNotice={setNotice}
      />

      <MemoComponentRackPanel
        panelRef={toolShell.componentRackRef} open={windows.componentRackOpen} components={ownedComponents}
        activeApplicationId={activeApplication.id} activeApplicationName={activeApplication.name}
        onSetComponentScope={componentMaster.setComponentScope}
        designTokens={designSystem.designTokens} assets={mergedWorkspaceAssets} searchQuery={toolShell.componentRackSearch}
        canSaveSelection={selectedNodes.length > 0} renamingComponentId={componentMaster.renamingComponentId}
        componentNameDraft={componentMaster.componentNameDraft} onSearchChange={toolShell.setComponentRackSearch}
        onCreateNewMaster={componentMaster.createNewMasterComponent}
        onSaveSelection={() => componentMaster.saveNodesAsComponent(focusedEditor.selectedNodes, focusedDocument.nodes)}
        onClose={toolShell.closeComponentRack} onInsertComponent={pageActions.insertOwnedComponent}
        onEditMaster={componentMaster.openMasterComponent}
        onAnimateComponent={componentMaster.openComponentAnimation}
        onStartRename={(c) => { componentMaster.setRenamingComponentId(c.id); componentMaster.setComponentNameDraft(c.name); }}
        onRenameDraftChange={componentMaster.setComponentNameDraft} onCommitRename={componentMaster.renameComponent}
        onCancelRename={() => componentMaster.setRenamingComponentId(null)} onDuplicateComponent={componentMaster.duplicateComponent}
        onDeleteComponent={(component) => { void componentMaster.deleteComponent(component); }}
        onToggleNodeLogic={(component) => designSystem.toggleComponentNodeLogic(component)}
      />

      <StatusBar
        layerCount={activeDocument.nodes.length}
        documentWidth={activeDocument.width}
        documentHeight={activeDocument.height}
        isHydrating={isHydrating}
        saveStatus={fileLifecycle.saveStatus}
        componentSaveStatus={componentMaster.componentSaveStatus}
        componentSaveError={componentMaster.componentSaveError}
        componentCleanupPending={componentMaster.componentCleanupPending}
        onRetryComponentSave={componentMaster.retryComponentCanvasSave}
        onRetryComponentCleanup={() => { void componentMaster.retryComponentBufferCleanup(); }}
      />

      <WorkspaceShellOverlays
        project={state.project}
        activePage={activePage}
        pages={pages}
        activeDocument={activeDocument}
        componentDocument={componentDocument}
        activeEditorId={activeEditorId}
        selectedMainNodeId={state.selectedNodeId}
        mainSelectedNodeIds={state.selectedNodeIds}
        componentSelectedNodeIds={componentState.selectedNodeIds}
        historyUndoCount={state.past.length}
        historyRedoCount={state.future.length}
        isHydrating={isHydrating}
        canPaste={clipboardRef.current !== null}
        notice={notice}
        mainCommandClient={mainCommandClient}
        getCommandClient={getCommandClient}
        selectionSourceRef={selectionSourceRef}
        activeMotionPage={activeMotionPage}
        motionExportProject={motionExportProject}
        windows={windows}
        toolShell={toolShell}
        designSystem={designSystem}
        layers={layers}
        selectionActions={selectionActions}
        componentMaster={componentMaster}
        dialogs={dialogs}
        fileLifecycle={fileLifecycle}
        motion={motion}
        onSetActiveEditorId={setActiveEditorId}
        onDeleteLayersSafely={deleteLayersSafely}
        onApplyTemplatePackage={pageActions.applyTemplatePackage}
        onNotice={setNotice}
      />
    </div>
  );
}
