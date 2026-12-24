import type { RefObject } from 'preact';
import { getActiveApplication, getProjectApplications } from '../../core/document/applications';
import { getActiveDocument, getActivePage } from '../../core/document/project';
import type { EditorTarget, getActiveEditorContext } from '../editorContext';
import type { useWorkspaceStores } from '../useWorkspaceStores';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { useLayerPanelController } from './useLayerPanelController';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { usePageAndTemplateActions } from './usePageAndTemplateActions';
import type { useComponentMasterLifecycle } from './useComponentMasterLifecycle';
import type { useWorkspaceDialogs } from './useWorkspaceDialogs';
import type { useProjectFileLifecycle } from './useProjectFileLifecycle';
import type { useWorkspaceDerivedActions } from './useWorkspaceDerivedActions';
import type { useWorkspaceMotionBridge } from './useWorkspaceMotionBridge';
import type { NodeLogicOwnerContext } from './nodeLogicGraphHelpers';
import { PagesRackPanel } from './PagesRackPanel';
import { MemoComponentRackPanel } from './ComponentRackPanel';
import { StatusBar } from './StatusBar';
import { WorkspaceShellOverlays } from './WorkspaceShellOverlays';

type Stores = ReturnType<typeof useWorkspaceStores>;
type Windows = ReturnType<typeof useWorkspaceWindows>;
type ToolShell = ReturnType<typeof useWorkspaceToolState>;
type DesignSystem = ReturnType<typeof useDesignSystemActions>;
type Layers = ReturnType<typeof useLayerPanelController>;
type SelectionActions = ReturnType<typeof useSelectionAndVectorActions>;
type PageActions = ReturnType<typeof usePageAndTemplateActions>;
type ComponentMaster = ReturnType<typeof useComponentMasterLifecycle>;
type Dialogs = ReturnType<typeof useWorkspaceDialogs>;
type FileLifecycle = ReturnType<typeof useProjectFileLifecycle>;
type DerivedActions = ReturnType<typeof useWorkspaceDerivedActions>;
type MotionBridge = ReturnType<typeof useWorkspaceMotionBridge>;

export interface WorkspaceDockPanelsHostProps {
  state: Stores['state'];
  componentState: Stores['componentState'];
  activePage: ReturnType<typeof getActivePage>;
  activePageId: string;
  pages: Stores['state']['project']['pages'];
  projectApplications: ReturnType<typeof getProjectApplications>;
  activeApplication: ReturnType<typeof getActiveApplication>;
  ownedComponents: Stores['state']['project']['components'];
  activeDocument: ReturnType<typeof getActiveDocument>;
  componentDocument: ReturnType<typeof getActiveDocument>;
  activeEditorId: EditorTarget;
  selectedNodes: ReturnType<typeof getActiveEditorContext>['selectedNodes'];
  focusedEditor: ReturnType<typeof getActiveEditorContext>;
  focusedDocument: ReturnType<typeof getActiveDocument>;
  mergedWorkspaceAssets: Stores['state']['project']['assets'];
  mainCommandClient: Stores['mainCommandClient'];
  getCommandClient: Stores['getCommandClient'];
  selectionSourceRef: RefObject<'layers' | 'canvas'>;
  activeMotionPage: MotionBridge['activeMotionPage'];
  motionExportProject: MotionBridge['motionExportProject'];
  windows: Windows;
  toolShell: ToolShell;
  designSystem: DesignSystem;
  layers: Layers;
  selectionActions: SelectionActions;
  componentMaster: ComponentMaster;
  dialogs: Dialogs;
  fileLifecycle: FileLifecycle;
  motion: MotionBridge['motion'];
  onSetActiveEditorId: (editorId: EditorTarget) => void;
  deleteLayersSafely: DerivedActions['deleteLayersSafely'];
  pageActions: PageActions;
  isHydrating: boolean;
  canPaste: boolean;
  notice: string;
  onNotice: (message: string) => void;
}

export function WorkspaceDockPanelsHost({
  state,
  componentState,
  activePage,
  activePageId,
  pages,
  projectApplications,
  activeApplication,
  ownedComponents,
  activeDocument,
  componentDocument,
  activeEditorId,
  selectedNodes,
  focusedEditor,
  focusedDocument,
  mergedWorkspaceAssets,
  mainCommandClient,
  getCommandClient,
  selectionSourceRef,
  activeMotionPage,
  motionExportProject,
  windows,
  toolShell,
  designSystem,
  layers,
  selectionActions,
  componentMaster,
  dialogs,
  fileLifecycle,
  motion,
  onSetActiveEditorId,
  deleteLayersSafely,
  pageActions,
  isHydrating,
  canPaste,
  notice,
  onNotice,
}: WorkspaceDockPanelsHostProps) {
  return (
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
    );
}
