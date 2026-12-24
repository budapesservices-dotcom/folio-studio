import type { JSX } from 'preact';
import { DEFAULT_TOOLBAR_HINT } from '../ToolbarHintBar';
import { isNodeLogicWorkspaceActive } from './workspaceWindowVisibility';
import { WorkspaceGlobalChrome } from './WorkspaceGlobalChrome';
import { WorkspaceCanvasHosts } from './WorkspaceCanvasHosts';
import { WorkspaceFooterPanels } from './WorkspaceFooterPanels';
import type { WorkspaceApplicationController } from '../WorkspaceApplicationController';

interface WorkspaceApplicationViewProps {
  workspace: WorkspaceApplicationController;
}

export function WorkspaceApplicationView({ workspace }: WorkspaceApplicationViewProps) {
  const { appShellRef, windows, nodeLogicVisible, isHydrating, panelResize, toolShell } = workspace;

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
      <WorkspaceGlobalChrome workspace={workspace} />
      <WorkspaceCanvasHosts workspace={workspace} />
      <WorkspaceFooterPanels workspace={workspace} />
    </div>
  );
}
