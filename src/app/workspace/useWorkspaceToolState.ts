import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  getLoadedStudioTool,
  getStudioToolMetadata,
  getStudioToolGroupsForWorkspace,
  isToolAvailableInWorkspace,
  loadStudioTool,
} from '../../engines/canvas/tools/studioRegistry';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  type CanvasToolId,
  type CanvasToolOptions,
  type WorkspaceToolMode,
} from '../../engines/canvas/tools/types';
import type { EditorTarget } from '../editorContext';
import { createToolbarHintStore } from '../ToolbarHintBar';
import type { TopMenuId } from './GlobalToolbar';
import type { CodeWorkspaceViewMode } from './useCodeWorkspace';

export interface UseWorkspaceToolStateOptions {
  activeEditorId: EditorTarget;
  workspaceToolMode?: WorkspaceToolMode;
  resizingPanelRef: { current: 'layers' | 'inspector' | null };
  setActiveEditorId: (target: EditorTarget) => void;
  setPagesRackOpen: (open: boolean) => void;
  setComponentRackOpen: (open: boolean) => void;
  onToolLoadError?: (message: string) => void;
}

export function useWorkspaceToolState({
  activeEditorId,
  workspaceToolMode = 'design',
  resizingPanelRef,
  setActiveEditorId,
  setPagesRackOpen,
  setComponentRackOpen,
  onToolLoadError,
}: UseWorkspaceToolStateOptions) {
  const toolbarHintStore = useMemo(() => createToolbarHintStore(), []);
  const projectFileInputRef = useRef<HTMLInputElement>(null);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const toolRailRef = useRef<HTMLElement | null>(null);
  const pagesRackRef = useRef<HTMLElement | null>(null);
  const componentRackRef = useRef<HTMLElement | null>(null);
  const pagesRackToggleRef = useRef<HTMLButtonElement | null>(null);
  const componentRackToggleRef = useRef<HTMLButtonElement | null>(null);
  const toolSelectionRequestRef = useRef(0);

  const [openMenu, setOpenMenu] = useState<TopMenuId | null>(null);
  const [toolRackOpen, setToolRackOpen] = useState<string | null>(null);
  const [codeWorkspaceOpen, setCodeWorkspaceOpen] = useState(false);
  const [motionExportOpen, setMotionExportOpen] = useState(false);
  const [codeWorkspaceLaunch, setCodeWorkspaceLaunch] = useState<{
    viewMode: CodeWorkspaceViewMode;
    pageId?: string;
    nonce: number;
  }>({ viewMode: 'code', nonce: 0 });
  const [workspaceTools, setWorkspaceTools] = useState<Record<EditorTarget, CanvasToolId>>({
    main: 'select',
    component: 'select',
  });
  const [animationTools, setAnimationTools] = useState<Record<EditorTarget, CanvasToolId>>({
    main: 'bone-select',
    component: 'bone-select',
  });
  const [toolOptions, setToolOptions] = useState<CanvasToolOptions>(DEFAULT_CANVAS_TOOL_OPTIONS);
  const [componentRackSearch, setComponentRackSearch] = useState('');

  // Close any open tool popover cleanly whenever switching between Design and Animation modes.
  useEffect(() => {
    setToolRackOpen(null);
  }, [workspaceToolMode]);

  const closePagesRack = useCallback(() => {
    if (pagesRackRef.current?.contains(document.activeElement)) {
      pagesRackToggleRef.current?.focus({ preventScroll: true });
    }
    setPagesRackOpen(false);
  }, [setPagesRackOpen]);

  const closeComponentRack = useCallback(() => {
    if (componentRackRef.current?.contains(document.activeElement)) {
      componentRackToggleRef.current?.focus({ preventScroll: true });
    }
    setComponentRackOpen(false);
  }, [setComponentRackOpen]);

  const updateToolbarHint = useCallback(
    (panel: string, description: string, shortcuts: string[] = []) => {
      if (resizingPanelRef.current !== null) return;
      toolbarHintStore.setHint({ panel, description, shortcuts });
    },
    [toolbarHintStore, resizingPanelRef],
  );

  const activeCanvasToolId =
    workspaceToolMode === 'animation'
      ? animationTools[activeEditorId]
      : workspaceTools[activeEditorId];
  const activeToolGroups = useMemo(
    () => getStudioToolGroupsForWorkspace(activeEditorId, workspaceToolMode),
    [activeEditorId, workspaceToolMode],
  );

  const setWorkspaceToolId = useCallback(
    (target: EditorTarget, toolId: CanvasToolId, modeOverride?: WorkspaceToolMode) => {
      const resolvedMode = modeOverride ?? workspaceToolMode;
      const fallbackTool: CanvasToolId = resolvedMode === 'animation' ? 'bone-select' : 'select';
      const resolvedToolId = isToolAvailableInWorkspace(toolId, target, resolvedMode)
        ? toolId
        : fallbackTool;
      if (resolvedMode === 'animation') {
        setAnimationTools((current) =>
          current[target] === resolvedToolId ? current : { ...current, [target]: resolvedToolId },
        );
      } else {
        setWorkspaceTools((current) =>
          current[target] === resolvedToolId ? current : { ...current, [target]: resolvedToolId },
        );
      }
    },
    [workspaceToolMode],
  );

  const updateToolOptions = useCallback((patch: Partial<CanvasToolOptions>) => {
    setToolOptions((current) => ({ ...current, ...patch }));
  }, []);

  const applySampledColorOption = useCallback((color: string, colorTarget: 'fill' | 'stroke') => {
    setToolOptions((current) => ({
      ...current,
      ...(colorTarget === 'stroke' ? { strokeColor: color } : { fillColor: color }),
      brushColor: color,
      brushTokenId: undefined,
      paintBucketColor: color,
      paintBucketTokenId: undefined,
    }));
  }, []);

  const chooseCanvasTool = useCallback(
    (toolId: CanvasToolId, target: EditorTarget = activeEditorId, modeOverride?: WorkspaceToolMode) => {
      const resolvedMode = modeOverride ?? workspaceToolMode;
      const fallbackTool: CanvasToolId = resolvedMode === 'animation' ? 'bone-select' : 'select';
      const resolvedToolId = isToolAvailableInWorkspace(toolId, target, resolvedMode)
        ? toolId
        : fallbackTool;
      const requestId = ++toolSelectionRequestRef.current;
      const metadata = getStudioToolMetadata(resolvedToolId);

      // Keep the UI hint responsive, but do not mark a lazy tool active until its
      // behavior module is ready. Canvas deliberately ignores pointer input while
      // an unloaded handler is resolving, so committing the selection afterwards
      // prevents the first drag/click from being lost.
      setToolRackOpen(null);
      updateToolbarHint(
        metadata.label.toUpperCase(),
        metadata.description,
        metadata.shortcut ? [`KEY: ${metadata.shortcut.toUpperCase()}`] : [],
      );

      const commitSelection = (tool: { label: string; description: string; shortcut?: string }) => {
        if (toolSelectionRequestRef.current !== requestId) return;
        setWorkspaceToolId(target, resolvedToolId, resolvedMode);
        updateToolbarHint(
          tool.label.toUpperCase(),
          tool.description,
          tool.shortcut ? [`KEY: ${tool.shortcut.toUpperCase()}`] : [],
        );
      };

      const loadedTool = getLoadedStudioTool(resolvedToolId);
      if (loadedTool) {
        commitSelection(loadedTool);
        return;
      }

      void loadStudioTool(resolvedToolId)
        .then(commitSelection)
        .catch((error: unknown) => {
          if (toolSelectionRequestRef.current !== requestId) return;
          const detail = error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'The tool module could not be loaded.';
          onToolLoadError?.(`Could not load the ${metadata.label} tool. ${detail}`);
        });
    },
    [activeEditorId, workspaceToolMode, setWorkspaceToolId, updateToolbarHint, onToolLoadError],
  );

  const openLivePreviewForPage = useCallback(
    (pageId?: string) => {
      setActiveEditorId('main');
      setCodeWorkspaceLaunch((current) => ({ viewMode: 'preview', pageId, nonce: current.nonce + 1 }));
      setCodeWorkspaceOpen(true);
    },
    [setActiveEditorId],
  );

  return {
    toolbarHintStore,
    projectFileInputRef,
    menuBarRef,
    toolRailRef,
    pagesRackRef,
    componentRackRef,
    pagesRackToggleRef,
    componentRackToggleRef,
    openMenu,
    setOpenMenu,
    toolRackOpen,
    setToolRackOpen,
    codeWorkspaceOpen,
    setCodeWorkspaceOpen,
    motionExportOpen,
    setMotionExportOpen,
    codeWorkspaceLaunch,
    workspaceToolMode,
    workspaceTools,
    setWorkspaceTools,
    animationTools,
    setAnimationTools,
    toolOptions,
    componentRackSearch,
    setComponentRackSearch,
    closePagesRack,
    closeComponentRack,
    updateToolbarHint,
    activeCanvasToolId,
    activeToolGroups,
    setWorkspaceToolId,
    updateToolOptions,
    applySampledColorOption,
    chooseCanvasTool,
    openLivePreviewForPage,
  };
}
