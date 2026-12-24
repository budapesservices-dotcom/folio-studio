import type { JSX, RefObject } from 'preact';
import { memo } from 'preact/compat';
import { useState } from 'preact/hooks';
import type { PathfinderOperation } from '../../core/document/vector';
import type { CanvasToolId } from '../../core/tools/operationContract';
import { ToolbarHintBar, type ToolbarHintStore } from '../ToolbarHintBar';
import type { WorkspacePreferencesLoadResult } from '../workspacePreferences';
import { GlobalToolbarMenus } from './GlobalToolbarMenus';
import { GlobalToolbarPanelToggles } from './GlobalToolbarPanelToggles';
import { GlobalToolbarProjectName } from './GlobalToolbarProjectName';
import { GlobalToolbarUtilities } from './GlobalToolbarUtilities';
import type { ProjectImportOutcome } from './useProjectFileLifecycle';

export type TopMenuId = 'file' | 'edit' | 'view' | 'tools' | 'option' | 'help';

export interface GlobalToolbarMenuActions {
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  hasClipboard: boolean;
  canGroup: boolean;
  canUngroup: boolean;
  canMask: boolean;
  canUnmask: boolean;
  canPathfinder: boolean;
  canCombine?: boolean;
  canConvertToPath: boolean;
  activeToolId: CanvasToolId;
  activeThemeId: string;
  themes: ReadonlyArray<{ id: string; name: string }>;
  onUndo: () => void;
  onRedo: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onSelectAll: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onCombine?: () => void;
  onCreateMask: () => void;
  onRemoveMask: () => void;
  onDelete: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onSelectTool: (toolId: CanvasToolId) => void;
  onPathfinder: (operation: PathfinderOperation) => void;
  onConvertToPath: () => void;
  onRotate90: () => void;
  onSelectTheme: (themeId: string) => void;
}

export interface GlobalToolbarProps {
  projectName: string;
  isHydrating: boolean;
  openMenu: TopMenuId | null;
  menuActions: GlobalToolbarMenuActions;
  menuBarRef: RefObject<HTMLDivElement>;
  projectFileInputRef: RefObject<HTMLInputElement>;
  pagesRackToggleRef: RefObject<HTMLButtonElement>;
  componentRackToggleRef: RefObject<HTMLButtonElement>;
  tokensRackToggleRef: RefObject<HTMLButtonElement>;
  projectNameEditing: boolean;
  projectNameDraft: string;
  pagesRackOpen: boolean;
  componentRackOpen: boolean;
  tokensRackOpen: boolean;
  layersVisible: boolean;
  inspectorVisible: boolean;
  canvasClosed: boolean;
  canvasMinimized: boolean;
  componentCanvasOpen: boolean;
  componentCanvasClosed: boolean;
  componentCanvasMinimized: boolean;
  nodeLogicOpen: boolean;
  nodeLogicClosed: boolean;
  nodeLogicMinimized: boolean;
  animationWorkspaceOpen: boolean;
  codeWorkspaceOpen: boolean;
  shortcutsModalOpen: boolean;
  projectLibraryOpen?: boolean;
  templateStudioOpen?: boolean;
  toolbarHintStore: ToolbarHintStore;
  onToggleMenu: (menu: TopMenuId) => void;
  onCloseMenus: () => void;
  onRequestNewProject?: () => void;
  onOpenProjectPicker: () => void;
  onProjectFileSelected: (file: File) => void | Promise<ProjectImportOutcome | void>;
  onExportCurrentProject: () => void;
  onExportCurrentProjectArchive?: () => void;
  onOpenProjectLibrary?: () => void;
  onOpenSaveAsTemplate?: () => void;
  onOpenAdminTemplateLibrary?: () => void;
  onExportActiveCanvasSvg: () => void;
  onExportActiveCanvasPng: () => void;
  onOpenMotionExport?: () => void;
  onResetWindowLayout: () => void;
  onOpenShortcutsModal: () => void;
  onOpenDiagnosticsModal?: () => void;
  onStartProjectRename: () => void;
  onProjectNameDraftChange: (value: string) => void;
  onCommitProjectRename: () => void;
  onCancelProjectRename: () => void;
  onTogglePagesRack: () => void;
  onToggleComponentRack: () => void;
  onToggleTokensRack: () => void;
  onToggleLayersVisible: () => void;
  onToggleInspectorVisible: () => void;
  onToggleMainCanvas: () => void;
  onToggleComponentCanvas: () => void;
  onToggleNodeLogic: () => void;
  onToggleAnimationWorkspace: () => void;
  onToggleCodeWorkspace: () => void;
  prototypeCanvasVisible?: boolean;
  onTogglePrototypeCanvas?: () => void;
  onEnterFullscreen: () => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
}

interface GlobalToolbarInnerProps {
  projectName: string;
  isHydrating: boolean;
  openMenu: TopMenuId | null;
  menuCanUndo: boolean;
  menuCanRedo: boolean;
  menuHasSelection: boolean;
  menuHasClipboard: boolean;
  menuCanGroup: boolean;
  menuCanUngroup: boolean;
  menuCanMask: boolean;
  menuCanUnmask: boolean;
  menuCanPathfinder: boolean;
  menuCanCombine: boolean;
  menuHasCombine: boolean;
  menuCanConvertToPath: boolean;
  menuActiveToolId: CanvasToolId;
  menuActiveThemeId: string;
  menuThemes: ReadonlyArray<{ id: string; name: string }>;
  menuBarRef: RefObject<HTMLDivElement>;
  projectFileInputRef: RefObject<HTMLInputElement>;
  pagesRackToggleRef: RefObject<HTMLButtonElement>;
  componentRackToggleRef: RefObject<HTMLButtonElement>;
  tokensRackToggleRef: RefObject<HTMLButtonElement>;
  projectNameEditing: boolean;
  projectNameDraft: string;
  pagesRackOpen: boolean;
  componentRackOpen: boolean;
  tokensRackOpen: boolean;
  layersVisible: boolean;
  inspectorVisible: boolean;
  canvasClosed: boolean;
  canvasMinimized: boolean;
  componentCanvasOpen: boolean;
  componentCanvasClosed: boolean;
  componentCanvasMinimized: boolean;
  nodeLogicOpen: boolean;
  nodeLogicClosed: boolean;
  nodeLogicMinimized: boolean;
  animationWorkspaceOpen: boolean;
  codeWorkspaceOpen: boolean;
  prototypeCanvasVisible: boolean;
  onTogglePrototypeCanvas?: () => void;
  shortcutsModalOpen: boolean;
  projectLibraryOpen: boolean;
  templateStudioOpen: boolean;
  toolbarHintStore: ToolbarHintStore;
  hasRequestNewProject: boolean;
  hasExportArchive: boolean;
  hasOpenProjectLibrary: boolean;
  hasOpenSaveAsTemplate: boolean;
  hasOpenAdminTemplateLibrary: boolean;
  hasOpenMotionExport: boolean;
  hasOpenDiagnosticsModal: boolean;
  propsRef: { current: GlobalToolbarProps };
}

function GlobalToolbarBody({
  projectName,
  isHydrating,
  openMenu,
  menuBarRef,
  projectFileInputRef,
  pagesRackToggleRef,
  componentRackToggleRef,
  tokensRackToggleRef,
  projectNameEditing,
  projectNameDraft,
  pagesRackOpen,
  componentRackOpen,
  tokensRackOpen,
  layersVisible,
  inspectorVisible,
  canvasClosed,
  canvasMinimized,
  componentCanvasOpen,
  componentCanvasClosed,
  componentCanvasMinimized,
  nodeLogicOpen,
  nodeLogicClosed,
  nodeLogicMinimized,
  animationWorkspaceOpen,
  codeWorkspaceOpen,
  prototypeCanvasVisible,
  onTogglePrototypeCanvas,
  shortcutsModalOpen,
  projectLibraryOpen,
  templateStudioOpen,
  toolbarHintStore,
  hasRequestNewProject,
  hasExportArchive,
  hasOpenProjectLibrary,
  hasOpenSaveAsTemplate,
  hasOpenAdminTemplateLibrary,
  hasOpenMotionExport,
  hasOpenDiagnosticsModal,
  propsRef,
}: GlobalToolbarInnerProps) {
  const menuActions = propsRef.current.menuActions;
  const onToggleMenu = (menu: TopMenuId) => propsRef.current.onToggleMenu(menu);
  const onCloseMenus = () => propsRef.current.onCloseMenus();
  const onRequestNewProject = hasRequestNewProject ? () => propsRef.current.onRequestNewProject?.() : undefined;
  const onOpenProjectPicker = () => propsRef.current.onOpenProjectPicker();
  const onProjectFileSelected = (file: File) => propsRef.current.onProjectFileSelected(file);
  const onExportCurrentProject = () => propsRef.current.onExportCurrentProject();
  const onExportCurrentProjectArchive = hasExportArchive
    ? () => propsRef.current.onExportCurrentProjectArchive?.()
    : undefined;
  const onOpenProjectLibrary = hasOpenProjectLibrary
    ? () => propsRef.current.onOpenProjectLibrary?.()
    : undefined;
  const onOpenSaveAsTemplate = hasOpenSaveAsTemplate
    ? () => propsRef.current.onOpenSaveAsTemplate?.()
    : undefined;
  const onOpenAdminTemplateLibrary = hasOpenAdminTemplateLibrary
    ? () => propsRef.current.onOpenAdminTemplateLibrary?.()
    : undefined;
  const onExportActiveCanvasSvg = () => propsRef.current.onExportActiveCanvasSvg();
  const onExportActiveCanvasPng = () => propsRef.current.onExportActiveCanvasPng();
  const onOpenMotionExport = hasOpenMotionExport ? () => propsRef.current.onOpenMotionExport?.() : undefined;
  const onResetWindowLayout = () => propsRef.current.onResetWindowLayout();
  const onOpenShortcutsModal = () => propsRef.current.onOpenShortcutsModal();
  const onOpenDiagnosticsModal = hasOpenDiagnosticsModal
    ? () => propsRef.current.onOpenDiagnosticsModal?.()
    : undefined;
  const onStartProjectRename = () => propsRef.current.onStartProjectRename();
  const onProjectNameDraftChange = (value: string) => propsRef.current.onProjectNameDraftChange(value);
  const onCommitProjectRename = () => propsRef.current.onCommitProjectRename();
  const onCancelProjectRename = () => propsRef.current.onCancelProjectRename();
  const onTogglePagesRack = () => propsRef.current.onTogglePagesRack();
  const onToggleComponentRack = () => propsRef.current.onToggleComponentRack();
  const onToggleTokensRack = () => propsRef.current.onToggleTokensRack();
  const onToggleLayersVisible = () => propsRef.current.onToggleLayersVisible();
  const onToggleInspectorVisible = () => propsRef.current.onToggleInspectorVisible();
  const onToggleMainCanvas = () => propsRef.current.onToggleMainCanvas();
  const onToggleComponentCanvas = () => propsRef.current.onToggleComponentCanvas();
  const onToggleNodeLogic = () => propsRef.current.onToggleNodeLogic();
  const onToggleAnimationWorkspace = () => propsRef.current.onToggleAnimationWorkspace();
  const onToggleCodeWorkspace = () => propsRef.current.onToggleCodeWorkspace();
  const onEnterFullscreen = () => propsRef.current.onEnterFullscreen();
  const onUpdateToolbarHint = (panel: string, description: string, shortcuts?: string[]) =>
    propsRef.current.onUpdateToolbarHint(panel, description, shortcuts);

  const [importError, setImportError] = useState<string | null>(null);
  const [studioTheme, setStudioTheme] = useState<'dark' | 'light'>(() => {
    if (typeof document !== 'undefined' && document.documentElement.dataset.studioTheme === 'light') {
      return 'light';
    }
    return 'dark';
  });

  const handleToggleStudioTheme = () => {
    const nextTheme: 'dark' | 'light' = studioTheme === 'dark' ? 'light' : 'dark';
    setStudioTheme(nextTheme);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.studioTheme = nextTheme;
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute('content', nextTheme === 'light' ? '#f2f3f5' : '#141518');
      }
    }
    try {
      window.localStorage.setItem('folio.studio-theme.v1', nextTheme);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  };

  const handleOpenProjectPickerClick = () => {
    setImportError(null);
    onOpenProjectPicker();
  };

  const handleFileInputChange = async (event: JSX.TargetedEvent<HTMLInputElement, Event>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    // Clear the native input so the same file can be selected again after failure.
    input.value = '';
    if (!file) return;
    setImportError(null);
    try {
      const outcome = await onProjectFileSelected(file);
      if (outcome && outcome.ok === false) {
        setImportError(outcome.error.trim().length > 0
          ? outcome.error
          : 'Unable to open the selected .flop project file.');
      }
    } catch (error: unknown) {
      const detail = error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'Unable to open the selected .flop project file.';
      setImportError(detail);
    }
  };

  const handleRequestNewProject = onRequestNewProject
    ? () => {
        setImportError(null);
        onRequestNewProject();
      }
    : undefined;

  const runMenuAction = (action: () => void) => {
    onCloseMenus();
    action();
  };

  return (
    <header
      class={`global-toolbar-slot ${openMenu !== null ? 'has-open-menu' : ''}`}
      aria-label="FOLIO application toolbar"
    >
      <nav class="global-menu-bar" aria-label="Application menus">
        <div class="global-toolbar-left">
          <div class="global-brand-mark" aria-hidden="true" title="Folio Studio">
            <span class="global-brand-glyph">F</span>
          </div>
          <GlobalToolbarMenus
            isHydrating={isHydrating}
            openMenu={openMenu}
            menuActions={menuActions}
            menuBarRef={menuBarRef}
            projectFileInputRef={projectFileInputRef}
            pagesRackOpen={pagesRackOpen}
            componentRackOpen={componentRackOpen}
            tokensRackOpen={tokensRackOpen}
            layersVisible={layersVisible}
            inspectorVisible={inspectorVisible}
            nodeLogicOpen={nodeLogicOpen}
            animationWorkspaceOpen={animationWorkspaceOpen}
            codeWorkspaceOpen={codeWorkspaceOpen}
            onToggleMenu={onToggleMenu}
            onCloseMenus={onCloseMenus}
            onRunMenuAction={runMenuAction}
            onRequestNewProject={handleRequestNewProject}
            onOpenProjectPicker={handleOpenProjectPickerClick}
            onProjectFileInputChange={handleFileInputChange}
            onExportCurrentProject={onExportCurrentProject}
            onExportCurrentProjectArchive={onExportCurrentProjectArchive}
            onOpenProjectLibrary={onOpenProjectLibrary}
            onOpenSaveAsTemplate={onOpenSaveAsTemplate}
            onOpenAdminTemplateLibrary={onOpenAdminTemplateLibrary}
            onExportActiveCanvasSvg={onExportActiveCanvasSvg}
            onExportActiveCanvasPng={onExportActiveCanvasPng}
            onOpenMotionExport={onOpenMotionExport}
            onResetWindowLayout={onResetWindowLayout}
            onOpenShortcutsModal={onOpenShortcutsModal}
            onOpenDiagnosticsModal={onOpenDiagnosticsModal}
            onTogglePagesRack={onTogglePagesRack}
            onToggleComponentRack={onToggleComponentRack}
            onToggleTokensRack={onToggleTokensRack}
            onToggleLayersVisible={onToggleLayersVisible}
            onToggleInspectorVisible={onToggleInspectorVisible}
            onToggleNodeLogic={onToggleNodeLogic}
            onToggleAnimationWorkspace={onToggleAnimationWorkspace}
            onToggleCodeWorkspace={onToggleCodeWorkspace}
            onUpdateToolbarHint={onUpdateToolbarHint}
          />
        </div>

        <GlobalToolbarProjectName
          projectName={projectName}
          projectNameEditing={projectNameEditing}
          projectNameDraft={projectNameDraft}
          onStartProjectRename={onStartProjectRename}
          onProjectNameDraftChange={onProjectNameDraftChange}
          onCommitProjectRename={onCommitProjectRename}
          onCancelProjectRename={onCancelProjectRename}
        />

        <div class="global-panel-toggles" aria-label="Workspace panels">
          <GlobalToolbarPanelToggles
            pagesRackToggleRef={pagesRackToggleRef}
            componentRackToggleRef={componentRackToggleRef}
            tokensRackToggleRef={tokensRackToggleRef}
            pagesRackOpen={pagesRackOpen}
            componentRackOpen={componentRackOpen}
            tokensRackOpen={tokensRackOpen}
            layersVisible={layersVisible}
            inspectorVisible={inspectorVisible}
            canvasClosed={canvasClosed}
            canvasMinimized={canvasMinimized}
            componentCanvasOpen={componentCanvasOpen}
            componentCanvasClosed={componentCanvasClosed}
            componentCanvasMinimized={componentCanvasMinimized}
            nodeLogicOpen={nodeLogicOpen}
            nodeLogicClosed={nodeLogicClosed}
            nodeLogicMinimized={nodeLogicMinimized}
            animationWorkspaceOpen={animationWorkspaceOpen}
            codeWorkspaceOpen={codeWorkspaceOpen}
            prototypeCanvasVisible={prototypeCanvasVisible}
            onTogglePrototypeCanvas={onTogglePrototypeCanvas}
            onTogglePagesRack={onTogglePagesRack}
            onToggleComponentRack={onToggleComponentRack}
            onToggleTokensRack={onToggleTokensRack}
            onToggleLayersVisible={onToggleLayersVisible}
            onToggleInspectorVisible={onToggleInspectorVisible}
            onToggleMainCanvas={onToggleMainCanvas}
            onToggleComponentCanvas={onToggleComponentCanvas}
            onToggleNodeLogic={onToggleNodeLogic}
            onToggleAnimationWorkspace={onToggleAnimationWorkspace}
            onToggleCodeWorkspace={onToggleCodeWorkspace}
            onUpdateToolbarHint={onUpdateToolbarHint}
          />
          <span class="global-panel-group-divider" aria-hidden="true" />
          <GlobalToolbarUtilities
            studioTheme={studioTheme}
            projectLibraryOpen={projectLibraryOpen}
            templateStudioOpen={templateStudioOpen}
            shortcutsModalOpen={shortcutsModalOpen}
            isHydrating={isHydrating}
            onOpenProjectLibrary={onOpenProjectLibrary}
            onOpenSaveAsTemplate={onOpenSaveAsTemplate}
            onToggleStudioTheme={handleToggleStudioTheme}
            onOpenShortcutsModal={onOpenShortcutsModal}
            onEnterFullscreen={onEnterFullscreen}
            onUpdateToolbarHint={onUpdateToolbarHint}
          />
        </div>
      </nav>
      <ToolbarHintBar store={toolbarHintStore} />
      {importError && (
        <div class="project-import-error" role="alert" aria-live="assertive">
          <div class="project-import-error-copy">
            <strong>Project import blocked</strong>
            <span>{importError}</span>
          </div>
          <button
            type="button"
            class="project-import-error-dismiss"
            aria-label="Dismiss project import error"
            onClick={() => setImportError(null)}
          >
            Dismiss
          </button>
        </div>
      )}
    </header>
  );
}

const GlobalToolbarInner = memo(GlobalToolbarBody);

function buildGlobalToolbarInnerProps(
  props: GlobalToolbarProps,
  propsRef: { current: GlobalToolbarProps },
): GlobalToolbarInnerProps {
  const ma = props.menuActions;
  return {
    projectName: props.projectName,
    isHydrating: props.isHydrating,
    openMenu: props.openMenu,
    menuCanUndo: ma.canUndo,
    menuCanRedo: ma.canRedo,
    menuHasSelection: ma.hasSelection,
    menuHasClipboard: ma.hasClipboard,
    menuCanGroup: ma.canGroup,
    menuCanUngroup: ma.canUngroup,
    menuCanMask: ma.canMask,
    menuCanUnmask: ma.canUnmask,
    menuCanPathfinder: ma.canPathfinder,
    menuCanCombine: Boolean(ma.canCombine),
    menuHasCombine: Boolean(ma.onCombine),
    menuCanConvertToPath: ma.canConvertToPath,
    menuActiveToolId: ma.activeToolId,
    menuActiveThemeId: ma.activeThemeId,
    menuThemes: ma.themes,
    menuBarRef: props.menuBarRef,
    projectFileInputRef: props.projectFileInputRef,
    pagesRackToggleRef: props.pagesRackToggleRef,
    componentRackToggleRef: props.componentRackToggleRef,
    tokensRackToggleRef: props.tokensRackToggleRef,
    projectNameEditing: props.projectNameEditing,
    projectNameDraft: props.projectNameDraft,
    pagesRackOpen: props.pagesRackOpen,
    componentRackOpen: props.componentRackOpen,
    tokensRackOpen: props.tokensRackOpen,
    layersVisible: props.layersVisible,
    inspectorVisible: props.inspectorVisible,
    canvasClosed: props.canvasClosed,
    canvasMinimized: props.canvasMinimized,
    componentCanvasOpen: props.componentCanvasOpen,
    componentCanvasClosed: props.componentCanvasClosed,
    componentCanvasMinimized: props.componentCanvasMinimized,
    nodeLogicOpen: props.nodeLogicOpen,
    nodeLogicClosed: props.nodeLogicClosed,
    nodeLogicMinimized: props.nodeLogicMinimized,
    animationWorkspaceOpen: props.animationWorkspaceOpen,
    codeWorkspaceOpen: props.codeWorkspaceOpen,
    prototypeCanvasVisible: props.prototypeCanvasVisible ?? false,
    onTogglePrototypeCanvas: props.onTogglePrototypeCanvas,
    shortcutsModalOpen: props.shortcutsModalOpen,
    projectLibraryOpen: props.projectLibraryOpen ?? false,
    templateStudioOpen: props.templateStudioOpen ?? false,
    toolbarHintStore: props.toolbarHintStore,
    hasRequestNewProject: Boolean(props.onRequestNewProject),
    hasExportArchive: Boolean(props.onExportCurrentProjectArchive),
    hasOpenProjectLibrary: Boolean(props.onOpenProjectLibrary),
    hasOpenSaveAsTemplate: Boolean(props.onOpenSaveAsTemplate),
    hasOpenAdminTemplateLibrary: Boolean(props.onOpenAdminTemplateLibrary),
    hasOpenMotionExport: Boolean(props.onOpenMotionExport),
    hasOpenDiagnosticsModal: Boolean(props.onOpenDiagnosticsModal),
    propsRef,
  };
}

export function GlobalToolbar(props: GlobalToolbarProps) {
  return GlobalToolbarBody(buildGlobalToolbarInnerProps(props, { current: props }));
}

export function MemoGlobalToolbar(props: GlobalToolbarProps) {
  const [propsRef] = useState<{ current: GlobalToolbarProps }>(() => ({ current: props }));
  propsRef.current = props;
  return <GlobalToolbarInner {...buildGlobalToolbarInnerProps(props, propsRef)} />;
}

export interface WorkspacePreferencesRecoveryBannerProps {
  status: WorkspacePreferencesLoadResult['status'];
  reviewRequired: boolean;
  onApprove: () => void;
}

export function WorkspacePreferencesRecoveryBanner({
  status,
  reviewRequired,
  onApprove,
}: WorkspacePreferencesRecoveryBannerProps) {
  if (!reviewRequired && status !== 'unsupported-newer-schema' && status !== 'storage-unavailable') {
    return null;
  }

  const copy = status === 'migrated'
    ? 'Legacy window settings were found. Review the restored layout before converting them to Workspace Preferences V1.'
    : status === 'recovered'
      ? 'Some saved layout values needed safe recovery. Review the restored layout before saving it.'
      : status === 'malformed'
        ? 'The saved workspace layout is unreadable. The app loaded safe defaults; replacing the damaged record requires your approval.'
        : status === 'unsupported-newer-schema'
          ? 'This layout was saved by a newer Folio version. Safe defaults are active and the newer record will not be overwritten.'
          : 'Browser storage is unavailable. Workspace layout changes cannot be saved in this session.';

  const actionLabel = status === 'migrated'
    ? 'Migrate saved layout'
    : status === 'malformed'
      ? 'Replace damaged layout'
      : 'Use recovered layout';

  return (
    <div class="workspace-preferences-recovery" role="status" aria-live="polite">
      <div class="workspace-preferences-recovery-copy">
        <strong>Workspace layout preferences</strong>
        <span>{copy}</span>
      </div>
      {reviewRequired && (
        <button type="button" onClick={onApprove}>
          {actionLabel}
        </button>
      )}
    </div>
  );
}
