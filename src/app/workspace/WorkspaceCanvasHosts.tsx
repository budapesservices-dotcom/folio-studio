import { Fragment } from 'preact';
import { getActivePage } from '../../core/document/project';
import { getWindowZIndex } from '../windowManager';
import { buildMainPageRigDockProps } from './useWorkspaceMotionBridge';
import { MainCanvasWindow } from './CanvasWindows';
import { WorkspaceSecondaryWindowsHost } from './WorkspaceSecondaryWindowsHost';
import { WorkspaceInspectorHost } from './WorkspaceInspectorHost';
import type { WorkspaceApplicationController } from '../WorkspaceApplicationController';

interface WorkspaceCanvasHostsProps {
  workspace: WorkspaceApplicationController;
}

export function renderWorkspaceCanvasHosts({ workspace }: WorkspaceCanvasHostsProps) {
  const {
    activeEditorId, setActiveEditorId, setNotice, handleLogicRuntimeSnapshotChange,
    nodeLogicLeftSidebarPortalRef, nodeLogicRightSidebarPortalRef, selectionSourceRef,
    state, componentState, mainCommandClient, componentCommandClient, pageRigModeActive,
    mainRigPosesByRigId, windows, panelResize, toolShell, activeDocument,
    componentDocument, componentMaster, activePageId, focusedEditor,
    focusedDocument, selectedInstanceComponent, instanceOverrideTargets,
    focusedCommandClient, layers, nodeLogicOwnerContext, setNodeLogicOwnerContext,
    mergedWorkspaceAssets, quickInteractions, selectionActions, activeStudioActions,
    pageActions, handleInsertImageFiles, handleReplaceImageFile, handleUploadMediaAsset,
    handleImportFontFiles, designSystem, mainCanvasContextMenuExtras,
    componentCanvasContextMenuExtras, motion, stateMachine, inspectorSelectedNode,
    inspectorSelectedNodes, motionAutoKeyBridge, hasAnimatedComponentsOnMain,
    componentAnimPlaying, toggleComponentAnimPlaying, effectiveMainAnimationTimeMs,
    mainCanvasDocument, componentCanvasDocument, rigEditor, pathStudio,
    openComponentAnimationSurface, switchAnimationToComponentDesign, mainCanvasVisible,
    componentCanvasVisible, nodeLogicVisible, animationWorkspaceVisible,
    pendingOpenComponentName, activeLogicRuntime, prototypeBridge,
  } = workspace;

  return (
    <Fragment>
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
        prototypeCanvasDockProps={{
          project: state.project,
          activePageId,
          activeEditorId: 'main',
          previewStateId: prototypeBridge.secondaryHostProps.prototypeCanvasPreviewStateId,
          commandClient: mainCommandClient,
          onClose: prototypeBridge.toggleVisibility,
          onSelectStatePreview: prototypeBridge.secondaryHostProps.onSelectPrototypeStatePreview,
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
    </Fragment>
  );
}
