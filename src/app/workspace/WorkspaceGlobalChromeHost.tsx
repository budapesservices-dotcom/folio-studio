import { getStudioToolMetadata } from '../../engines/canvas/tools/studioRegistry';
import { runAbortFirstUndoRedo } from '../../engines/canvas/gestureSessionGate';
import type { EditorTarget } from '../editorContext';
import type { WorkspaceToolMode } from '../../engines/canvas/tools/types';
import type { useWorkspaceStores } from '../useWorkspaceStores';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { useWorkspaceChromeActions } from './useWorkspaceChromeActions';
import type { useWorkspaceDialogs } from './useWorkspaceDialogs';
import type { useProjectFileLifecycle } from './useProjectFileLifecycle';
import type { usePageAndTemplateActions } from './usePageAndTemplateActions';
import type { useWorkspaceDerivedActions } from './useWorkspaceDerivedActions';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { getActiveEditorContext } from '../editorContext';
import type { RigEditorController } from './useRigEditorController';
import { MemoGlobalToolbar, WorkspacePreferencesRecoveryBanner } from './GlobalToolbar';
import { ToolRail } from './ToolRail';
import { shouldShowGlobalToolRail } from './workspaceWindowVisibility';

type Stores = ReturnType<typeof useWorkspaceStores>;
type Windows = ReturnType<typeof useWorkspaceWindows>;
type ToolShell = ReturnType<typeof useWorkspaceToolState>;
type DesignSystem = ReturnType<typeof useDesignSystemActions>;
type ChromeActions = ReturnType<typeof useWorkspaceChromeActions>;
type Dialogs = ReturnType<typeof useWorkspaceDialogs>;
type FileLifecycle = ReturnType<typeof useProjectFileLifecycle>;
type PageActions = ReturnType<typeof usePageAndTemplateActions>;
type DerivedActions = ReturnType<typeof useWorkspaceDerivedActions>;
type SelectionActions = ReturnType<typeof useSelectionAndVectorActions>;

export interface WorkspaceGlobalChromeHostProps {
  state: Stores['state'];
  windows: Windows;
  toolShell: ToolShell;
  designSystem: DesignSystem;
  chromeActions: ChromeActions;
  dialogs: Dialogs;
  fileLifecycle: FileLifecycle;
  pageActions: PageActions;
  rigEditor: RigEditorController;
  globalMenuActions: DerivedActions['globalMenuActions'];
  focusedEditor: ReturnType<typeof getActiveEditorContext>;
  focusedCommandClient: ReturnType<Stores['getCommandClient']>;
  activeStudioActions: ReturnType<SelectionActions['createStudioActionsForTarget']>;
  mergedWorkspaceAssets: Stores['state']['project']['assets'];
  isHydrating: boolean;
  effectiveToolEditorId: EditorTarget;
  workspaceToolMode: WorkspaceToolMode;
  nodeLogicVisible: boolean;
  onToggleCodeWorkspace: () => void;
  onNotice: (message: string) => void;
}

export function WorkspaceGlobalChromeHost({
  state,
  windows,
  toolShell,
  designSystem,
  chromeActions,
  dialogs,
  fileLifecycle,
  pageActions,
  rigEditor,
  globalMenuActions,
  focusedEditor,
  focusedCommandClient,
  activeStudioActions,
  mergedWorkspaceAssets,
  isHydrating,
  effectiveToolEditorId,
  workspaceToolMode,
  nodeLogicVisible,
  onToggleCodeWorkspace,
  onNotice,
}: WorkspaceGlobalChromeHostProps) {
  return (
    <>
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
        onToggleCodeWorkspace={onToggleCodeWorkspace}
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
            onNotice('Select a bone in a valid rig to enable IK.');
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

    </>
  );
}
