import { Fragment } from 'preact';
import { PagesRackPanel } from './PagesRackPanel';
import { MemoComponentRackPanel } from './ComponentRackPanel';
import { StatusBar } from './StatusBar';
import { WorkspaceShellOverlays } from './WorkspaceShellOverlays';
import type { WorkspaceApplicationController } from '../WorkspaceApplicationController';

interface WorkspaceFooterPanelsProps {
  workspace: WorkspaceApplicationController;
}

export function renderWorkspaceFooterPanels({ workspace }: WorkspaceFooterPanelsProps) {
  const {
    activeEditorId, setActiveEditorId, notice, setNotice, selectionSourceRef,
    clipboardRef, state, componentState, mainCommandClient, getCommandClient,
    windows, toolShell, activeDocument, componentDocument, fileLifecycle,
    componentMaster, isHydrating, pages, activePageId, activePage,
    projectApplications, activeApplication, ownedComponents, focusedEditor,
    focusedDocument, selectedNodes, layers, dialogs, mergedWorkspaceAssets,
    selectionActions, pageActions, designSystem, deleteLayersSafely,
    activeMotionPage, motionExportProject, motion,
  } = workspace;

  return (
    <Fragment>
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
    </Fragment>
  );
}
