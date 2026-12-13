import { getWindowZIndex, type WorkspaceStackTarget } from '../windowManager';

/** True only while Node Logic owns the foreground workspace chrome. */
export function isNodeLogicWorkspaceActive(
  nodeLogicVisible: boolean,
  activeWindowId: WorkspaceStackTarget,
): boolean {
  return nodeLogicVisible && activeWindowId === 'node-logic';
}

/** The global canvas Tool Rail has no tools in Node Logic; its workspace has a dedicated palette. */
export function shouldShowGlobalToolRail(
  nodeLogicVisible: boolean,
  activeWindowId: WorkspaceStackTarget,
): boolean {
  return !isNodeLogicWorkspaceActive(nodeLogicVisible, activeWindowId);
}

export interface WorkspaceWindowVisibilityInput {
  readonly windowOrder: readonly WorkspaceStackTarget[];
  readonly canvasClosed: boolean;
  readonly canvasMinimized: boolean;
  readonly canvasFloating: boolean;
  readonly componentCanvasOpen: boolean;
  readonly componentCanvasClosed: boolean;
  readonly componentCanvasMinimized: boolean;
  readonly componentCanvasFloating: boolean;
  readonly nodeLogicOpen: boolean;
  readonly nodeLogicClosed: boolean;
  readonly nodeLogicMinimized: boolean;
  readonly nodeLogicFloating: boolean;
  readonly animationWorkspaceOpen: boolean;
  readonly animationWorkspaceFloating: boolean;
}

export interface WorkspaceWindowVisibility {
  readonly mainCanvasVisible: boolean;
  readonly componentCanvasVisible: boolean;
  readonly nodeLogicVisible: boolean;
  readonly animationWorkspaceVisible: boolean;
}

/**
 * Computes docked vs. floating visibility for the primary studio windows from
 * their z-order stacking and open/minimized/closed state.
 */
export function computeWorkspaceWindowVisibility(
  windows: WorkspaceWindowVisibilityInput,
): WorkspaceWindowVisibility {
  const animationWorkspaceCoversDocked =
    windows.animationWorkspaceOpen && !windows.animationWorkspaceFloating;
  const mainZ = getWindowZIndex(windows.windowOrder, 'main-canvas');
  const componentZ = getWindowZIndex(windows.windowOrder, 'component-canvas');
  const nodeLogicZ = getWindowZIndex(windows.windowOrder, 'node-logic');

  const componentCoversDockedMain =
    windows.componentCanvasOpen &&
    !windows.componentCanvasFloating &&
    !windows.canvasFloating &&
    componentZ > mainZ;
  const nodeLogicCoversDockedMain =
    windows.nodeLogicOpen &&
    !windows.nodeLogicFloating &&
    !windows.canvasFloating &&
    nodeLogicZ > mainZ;
  const mainCanvasVisible =
    !windows.canvasClosed &&
    !windows.canvasMinimized &&
    !componentCoversDockedMain &&
    !nodeLogicCoversDockedMain &&
    !(animationWorkspaceCoversDocked && !windows.canvasFloating);

  const mainCoversDockedComponent =
    !windows.canvasClosed &&
    !windows.canvasMinimized &&
    !windows.canvasFloating &&
    !windows.componentCanvasFloating &&
    mainZ > componentZ;
  const nodeLogicCoversDockedComponent =
    windows.nodeLogicOpen &&
    !windows.nodeLogicFloating &&
    !windows.componentCanvasFloating &&
    nodeLogicZ > componentZ;
  const componentCanvasVisible =
    !windows.componentCanvasClosed &&
    !windows.componentCanvasMinimized &&
    !mainCoversDockedComponent &&
    !nodeLogicCoversDockedComponent &&
    !(animationWorkspaceCoversDocked && !windows.componentCanvasFloating);

  const mainCoversDockedNodeLogic =
    !windows.canvasClosed &&
    !windows.canvasMinimized &&
    !windows.canvasFloating &&
    !windows.nodeLogicFloating &&
    mainZ > nodeLogicZ;
  const componentCoversDockedNodeLogic =
    windows.componentCanvasOpen &&
    !windows.componentCanvasFloating &&
    !windows.nodeLogicFloating &&
    componentZ > nodeLogicZ;
  const nodeLogicVisible =
    !windows.nodeLogicClosed &&
    !windows.nodeLogicMinimized &&
    !mainCoversDockedNodeLogic &&
    !componentCoversDockedNodeLogic &&
    !(animationWorkspaceCoversDocked && !windows.nodeLogicFloating);

  return {
    mainCanvasVisible,
    componentCanvasVisible,
    nodeLogicVisible,
    animationWorkspaceVisible: windows.animationWorkspaceOpen,
  };
}
