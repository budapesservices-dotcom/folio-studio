import { DEFAULT_TOOLBAR_HINT } from '../ToolbarHintBar';
import { getStudioToolMetadata } from '../../engines/canvas/tools/studioRegistry';
import { MemoGlobalToolbar, WorkspacePreferencesRecoveryBanner } from './GlobalToolbar';
import { ToolRail } from './ToolRail';
import { LayersPanel } from './LayersPanel';
import { shouldShowGlobalToolRail } from './workspaceWindowVisibility';
import type { WorkspaceApplicationController } from '../WorkspaceApplicationController';

interface WorkspaceGlobalChromeProps {
  workspace: WorkspaceApplicationController;
}

export function WorkspaceGlobalChrome({ workspace }: WorkspaceGlobalChromeProps) {
  const {
    activeEditorId, setActiveEditorId, setNotice, nodeLogicLeftSidebarPortalRef,
    clipboardRef, state, windows, workspaceToolMode, effectiveToolEditorId,
    panelResize, toolShell, activeDocument, fileLifecycle, isHydrating,
    focusedEditor, focusedDocument, focusedPage, layerContextLabel, layerContextTitle,
    focusedCommandClient, layers, dialogs, mergedWorkspaceAssets, selectionActions,
    activeStudioActions, pageActions, designSystem, globalMenuActions, rigEditor,
    chromeActions, nodeLogicVisible, prototypeBridge,
  } = workspace;

  return (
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
        onSelectLayer={(nodeId, modifiers) => prototypeBridge.handleLayerTreeSelect(nodeId, modifiers, layers.selectLayerFromPanel)}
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
  );
}
