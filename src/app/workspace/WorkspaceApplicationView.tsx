import type { JSX } from 'preact';
import { getActivePage } from '../../core/document/project';
import { getStudioToolMetadata } from '../../engines/canvas/tools/studioRegistry';
import { runAbortFirstUndoRedo } from '../../engines/canvas/gestureSessionGate';
import { getWindowZIndex } from '../windowManager';
import { DEFAULT_TOOLBAR_HINT } from '../ToolbarHintBar';
import { buildMainPageRigDockProps } from './useWorkspaceMotionBridge';
import { MemoGlobalToolbar, WorkspacePreferencesRecoveryBanner } from './GlobalToolbar';
import { ToolRail } from './ToolRail';
import { LayersPanel } from './LayersPanel';
import { MainCanvasWindow } from './CanvasWindows';
import { PagesRackPanel } from './PagesRackPanel';
import { MemoComponentRackPanel } from './ComponentRackPanel';
import { WorkspaceInspectorHost } from './WorkspaceInspectorHost';
import { WorkspaceSecondaryWindowsHost } from './WorkspaceSecondaryWindowsHost';
import { WorkspaceShellOverlays } from './WorkspaceShellOverlays';
import { isNodeLogicWorkspaceActive, shouldShowGlobalToolRail } from './workspaceWindowVisibility';
import type { WorkspaceApplicationController } from '../WorkspaceApplicationController';

interface WorkspaceApplicationViewProps {
  workspace: WorkspaceApplicationController;
}

export function WorkspaceApplicationView({ workspace }: WorkspaceApplicationViewProps) {
  const {
    activeEditorId,
    setActiveEditorId,
    notice,
    setNotice,
    handleLogicRuntimeSnapshotChange,
    appShellRef,
    nodeLogicLeftSidebarPortalRef,
    nodeLogicRightSidebarPortalRef,
    selectionSourceRef,
    clipboardRef,
    state,
    componentState,
    mainCommandClient,
    componentCommandClient,
    getCommandClient,
    pageRigModeActive,
    mainRigPosesByRigId,
    windows,
    workspaceToolMode,
    effectiveToolEditorId,
    panelResize,
    toolShell,
    activeDocument,
    componentDocument,
    fileLifecycle,
    componentMaster,
    isHydrating,
    pages,
    activePageId,
    activePage,
    projectApplications,
    activeApplication,
    ownedComponents,
    focusedEditor,
    focusedDocument,
    focusedPage,
    layerContextLabel,
    layerContextTitle,
    selectedNodes,
    selectedInstanceComponent,
    instanceOverrideTargets,
    focusedCommandClient,
    layers,
    dialogs,
    nodeLogicOwnerContext,
    setNodeLogicOwnerContext,
    mergedWorkspaceAssets,
    quickInteractions,
    selectionActions,
    activeStudioActions,
    pageActions,
    handleInsertImageFiles,
    handleReplaceImageFile,
    handleUploadMediaAsset,
    handleImportFontFiles,
    designSystem,
    deleteLayersSafely,
    globalMenuActions,
    mainCanvasContextMenuExtras,
    componentCanvasContextMenuExtras,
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
    rigEditor,
    pathStudio,
    openComponentAnimationSurface,
    switchAnimationToComponentDesign,
    chromeActions,
    mainCanvasVisible,
    componentCanvasVisible,
    nodeLogicVisible,
    animationWorkspaceVisible,
    pendingOpenComponentName,
    activeLogicRuntime,
    prototypeBridge,
  } = workspace;

  return (
    <div
      ref={appShellRef}
      class={`app-shell ${windows.layersVisible ? '' : 'layers-hidden'} ${windows.inspectorVisible ? '' : 'inspector-hidden'} ${isNodeLogicWorkspaceActive(nodeLogicVisible, windows.activeWindowId) ? 'is-node-logic-active' : ''} ${isHydrating ? 'is-hydrating' : ''} ${panelResize.resizingPanel ? 'is-resizing-panel' : ''}`}
      style={{
        '--layers-panel-width': `${panelResize.panelWidthsRef.current.layers}px`,
        '--inspector-panel-width': `${panelResize.panelWidthsRef.current.inspector}px`,
      } as JSX.CSSProperties}
      data-active-window={windows.activeWindowId}
      data-save-status={fileLifecycle.saveStatus}
      data-test-active-editor={import.meta.env.MODE === 'test' ? activeEditorId : undefined}
      data-test-history-past={import.meta.env.MODE === 'test' ? focusedEditor.state.past.length : undefined}
      data-test-history-future={import.meta.env.MODE === 'test' ? focusedEditor.state.future.length : undefined}
      data-test-selected-path-geometry={import.meta.env.MODE === 'test'
        ? JSON.stringify(focusedDocument.nodes.filter(
            (node) => node.type === 'path' && focusedEditor.state.selectedNodeIds.includes(node.id),
          ))
        : undefined}
      data-test-history-last-path-before={import.meta.env.MODE === 'test'
        ? JSON.stringify(focusedEditor.state.past[focusedEditor.state.past.length - 1]?.pages.flatMap(
            (page) => page.documentDelta?.removedOrPreviousNodes
              .filter(([, node]) => node.type === 'path')
              .map(([id, node]) => ({
                id,
                x: node.x,
                y: node.y,
                points: node.type === 'path' ? node.points.map((point) => ({ id: point.id, x: point.x, y: point.y })) : [],
              })) ?? [],
          ) ?? [])
        : undefined}
      data-test-history-last-path-after={import.meta.env.MODE === 'test'
        ? JSON.stringify(focusedEditor.state.past[focusedEditor.state.past.length - 1]?.pages.flatMap(
            (page) => page.documentDelta?.addedOrNextNodes
              .filter(([, node]) => node.type === 'path')
              .map(([id, node]) => ({
                id,
                x: node.x,
                y: node.y,
                points: node.type === 'path' ? node.points.map((point) => ({ id: point.id, x: point.x, y: point.y })) : [],
              })) ?? [],
          ) ?? [])
        : undefined}
      data-test-history-redo-path-before={import.meta.env.MODE === 'test'
        ? JSON.stringify(focusedEditor.state.future[0]?.pages.flatMap(
            (page) => page.documentDelta?.removedOrPreviousNodes
              .filter(([, node]) => node.type === 'path')
              .map(([id, node]) => ({
                id,
                x: node.x,
                y: node.y,
                points: node.type === 'path' ? node.points.map((point) => ({ id: point.id, x: point.x, y: point.y })) : [],
              })) ?? [],
          ) ?? [])
        : undefined}
      data-test-history-redo-path-after={import.meta.env.MODE === 'test'
        ? JSON.stringify(focusedEditor.state.future[0]?.pages.flatMap(
            (page) => page.documentDelta?.addedOrNextNodes
              .filter(([, node]) => node.type === 'path')
              .map(([id, node]) => ({
                id,
                x: node.x,
                y: node.y,
                points: node.type === 'path' ? node.points.map((point) => ({ id: point.id, x: point.x, y: point.y })) : [],
              })) ?? [],
          ) ?? [])
        : undefined}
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
        onUndo={() => runAbortFirstUndoRedo('undo', () => focusedCommandClient.undo())}
        onRedo={() => runAbortFirstUndoRedo('redo', () => focusedCommandClient.redo())}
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
        onFocus={() => { windows.focusWindow('main-canvas'); setActiveEditorId('main'); selectionSourceRef.current = 'canvas'; prototypeBridge.clearPageAutoReveal(); }}
        onFocusMinimized={() => { windows.focusWindow('main-canvas'); setActiveEditorId('main'); }}
        onHoverHint={() => toolShell.updateToolbarHint('CANVAS', 'Scroll to pan vertically; Shift + scroll to pan horizontally; Ctrl/Cmd + scroll to zoom at pointer.', ['SCROLL: PAN Y', 'SHIFT + SCROLL: PAN X', 'CTRL/CMD + SCROLL: ZOOM'])}
        onAlign={(alignment) => selectionActions.alignSelection(alignment, 'main')}
        onDistribute={(axis) => selectionActions.distributeSelection(axis, 'main')}
        onUndo={() => focusedCommandClient.undo()}
        onRedo={() => focusedCommandClient.redo()}
        onZoomChange={windows.setZoom}
        onPanChange={windows.setMainPan}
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
        {...prototypeBridge.mainCanvasProps}
        prototypeCanvasVisible={prototypeBridge.visible}
        prototypeCanvasToggleEnabled={activeEditorId === 'main'}
        onTogglePrototypeCanvas={prototypeBridge.toggleVisibility}
        prototypeCanvasOverlayProps={{
          project: state.project,
          activePageId,
          activeEditorId: 'main',
          previewStateId: prototypeBridge.secondaryHostProps.prototypeCanvasPreviewStateId,
          selectedNodeIds: state.selectedNodeIds,
          onSelectNode: (nodeId) => mainCommandClient.selectNodes([nodeId], 'Select layer on Prototype artboard'),
          commandClient: mainCommandClient,
          onClose: prototypeBridge.toggleVisibility,
          onNotice: setNotice,
        }}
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
        {...prototypeBridge.secondaryHostProps}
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