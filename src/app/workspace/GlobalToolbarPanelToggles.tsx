import type { RefObject } from 'preact';
import { StudioIcon } from './StudioIcon';

export interface GlobalToolbarPanelTogglesProps {
  pagesRackToggleRef: RefObject<HTMLButtonElement>;
  componentRackToggleRef: RefObject<HTMLButtonElement>;
  tokensRackToggleRef: RefObject<HTMLButtonElement>;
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
  animationWorkspaceOpen?: boolean;
  codeWorkspaceOpen: boolean;
  motionTimelineOpen: boolean;
  onTogglePagesRack: () => void;
  onToggleComponentRack: () => void;
  onToggleTokensRack: () => void;
  onToggleLayersVisible: () => void;
  onToggleInspectorVisible: () => void;
  onToggleMainCanvas: () => void;
  onToggleComponentCanvas: () => void;
  onToggleNodeLogic: () => void;
  onToggleAnimationWorkspace?: () => void;
  onToggleCodeWorkspace: () => void;
  onToggleMotionTimeline: () => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
}

export function GlobalToolbarPanelToggles({
  pagesRackToggleRef,
  componentRackToggleRef,
  tokensRackToggleRef,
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
  animationWorkspaceOpen = false,
  codeWorkspaceOpen,
  motionTimelineOpen,
  onTogglePagesRack,
  onToggleComponentRack,
  onToggleTokensRack,
  onToggleLayersVisible,
  onToggleInspectorVisible,
  onToggleMainCanvas,
  onToggleComponentCanvas,
  onToggleNodeLogic,
  onToggleAnimationWorkspace,
  onToggleCodeWorkspace,
  onToggleMotionTimeline,
  onUpdateToolbarHint,
}: GlobalToolbarPanelTogglesProps) {
  return (
    <>
      <div class="global-panel-group" role="group" aria-label="Racks">
        <button
          ref={pagesRackToggleRef}
          class={`global-panel-toggle pages-rack-header-toggle ${pagesRackOpen ? 'active' : ''}`}
          type="button"
          title={pagesRackOpen ? 'Close Pages Rack' : 'Open Pages Rack'}
          aria-label={pagesRackOpen ? 'Close Pages Rack' : 'Open Pages Rack'}
          aria-pressed={pagesRackOpen}
          onClick={onTogglePagesRack}
          onMouseEnter={() => onUpdateToolbarHint('PAGES RACK', 'Manage the pages in this project.')}
        >
          <StudioIcon name="pages" />
        </button>
        <button
          ref={componentRackToggleRef}
          class={`global-panel-toggle component-rack-header-toggle ${componentRackOpen ? 'active' : ''}`}
          type="button"
          title={componentRackOpen ? 'Close Component Rack' : 'Open Component Rack'}
          aria-label={componentRackOpen ? 'Close Component Rack' : 'Open Component Rack'}
          aria-pressed={componentRackOpen}
          onClick={onToggleComponentRack}
          onMouseEnter={() => onUpdateToolbarHint('COMPONENT RACK', 'Browse and reuse components saved to your personal library.')}
        >
          <StudioIcon name="rack" />
        </button>
        <button
          ref={tokensRackToggleRef}
          class={`global-panel-toggle tokens-rack-header-toggle ${tokensRackOpen ? 'active' : ''}`}
          type="button"
          title={tokensRackOpen ? 'Close Design Tokens' : 'Open Design Tokens'}
          aria-label={tokensRackOpen ? 'Close Design Tokens' : 'Open Design Tokens'}
          aria-pressed={tokensRackOpen}
          onClick={onToggleTokensRack}
          onMouseEnter={() => onUpdateToolbarHint('DESIGN TOKENS', 'Manage semantic tokens, Light/Dark themes, and CSS custom properties.')}
        >
          <StudioIcon name="tokens" />
        </button>
      </div>
      <span class="global-panel-group-divider" aria-hidden="true" />
      <div class="global-panel-group" role="group" aria-label="Side panels">
        <button
          class={`global-panel-toggle ${layersVisible ? 'active' : ''}`}
          type="button"
          title="Show / hide Layers sidebar"
          aria-label="Show or hide Layers sidebar"
          aria-pressed={layersVisible}
          onClick={onToggleLayersVisible}
          onMouseEnter={() => onUpdateToolbarHint('LAYERS SIDEBAR', 'Show or hide the document Layers dock.')}
        >
          <StudioIcon name="sidebar" />
        </button>
        <button
          class={`global-panel-toggle inspector-header-toggle ${inspectorVisible ? 'active' : ''}`}
          type="button"
          title={inspectorVisible ? 'Hide Inspector' : 'Show Inspector'}
          aria-label={inspectorVisible ? 'Hide Inspector' : 'Show Inspector'}
          aria-pressed={inspectorVisible}
          onClick={onToggleInspectorVisible}
          onMouseEnter={() => onUpdateToolbarHint(
            'INSPECTOR',
            inspectorVisible
              ? 'Hide the properties Inspector. Selecting an object opens it automatically.'
              : 'Show the properties Inspector. Selecting an object also opens it automatically.',
          )}
        >
          <StudioIcon name="inspector" />
        </button>
      </div>
      <span class="global-panel-group-divider" aria-hidden="true" />
      <div class="global-panel-group" role="group" aria-label="Workspace windows">
        <button
          class={`global-panel-toggle canvas-header-toggle ${!canvasClosed && !canvasMinimized ? 'active' : ''}`}
          type="button"
          title={canvasClosed || canvasMinimized ? 'Open Canvas' : 'Close Canvas'}
          aria-label={canvasClosed || canvasMinimized ? 'Open Canvas' : 'Close Canvas'}
          aria-pressed={!canvasClosed && !canvasMinimized}
          onClick={onToggleMainCanvas}
          onMouseEnter={() => onUpdateToolbarHint('CANVAS WINDOW', canvasClosed || canvasMinimized ? 'Open the Canvas dock.' : 'Close the Canvas workspace.')}
        >
          <StudioIcon name="canvas" />
        </button>
        <button
          class={`global-panel-toggle component-canvas-header-toggle ${componentCanvasOpen ? 'active' : ''}`}
          type="button"
          title={componentCanvasClosed || componentCanvasMinimized ? 'Open Component Canvas' : 'Close Component Canvas'}
          aria-label={componentCanvasClosed || componentCanvasMinimized ? 'Open Component Canvas' : 'Close Component Canvas'}
          aria-pressed={componentCanvasOpen}
          onClick={onToggleComponentCanvas}
          onMouseEnter={() => onUpdateToolbarHint('COMPONENT CANVAS', componentCanvasClosed || componentCanvasMinimized ? 'Open the Component Canvas window.' : 'Close the Component Canvas window.')}
        >
          <StudioIcon name="componentCanvas" />
        </button>
        <button
          class={`global-panel-toggle node-logic-header-toggle ${nodeLogicOpen ? 'active' : ''}`}
          type="button"
          title={nodeLogicClosed || nodeLogicMinimized ? 'Open Node Logic' : 'Close Node Logic'}
          aria-label={nodeLogicClosed || nodeLogicMinimized ? 'Open Node Logic' : 'Close Node Logic'}
          aria-pressed={nodeLogicOpen}
          onClick={onToggleNodeLogic}
          onMouseEnter={() => onUpdateToolbarHint('NODE LOGIC', nodeLogicClosed || nodeLogicMinimized ? 'Open the Node Logic workspace.' : 'Close the Node Logic workspace.')}
        >
          <StudioIcon name="logicNodes" />
        </button>
        {onToggleAnimationWorkspace && (
          <button
            class={`global-panel-toggle animation-workspace-header-toggle ${animationWorkspaceOpen ? 'active' : ''}`}
            type="button"
            data-testid="animation-workspace-header-toggle"
            title={animationWorkspaceOpen ? 'Close Component Animation Workspace' : 'Open Component Animation Workspace'}
            aria-label={animationWorkspaceOpen ? 'Close Component Animation Workspace' : 'Open Component Animation Workspace'}
            aria-pressed={animationWorkspaceOpen}
            onClick={onToggleAnimationWorkspace}
            onMouseEnter={() => onUpdateToolbarHint(
              'ANIMATION WORKSPACE',
              animationWorkspaceOpen
                ? 'Close the dedicated Component Animation workspace.'
                : 'Open the dedicated Component-based Animation workspace with stage preview and Motion Timeline.',
            )}
          >
            <StudioIcon name="animationWorkspace" />
          </button>
        )}
        <button
          class={`global-panel-toggle code-studio-header-toggle ${codeWorkspaceOpen ? 'active' : ''}`}
          type="button"
          title={codeWorkspaceOpen ? 'Close Code & Preview Studio' : 'Open Code & Preview Studio'}
          aria-label={codeWorkspaceOpen ? 'Close Code & Preview Studio' : 'Open Code & Preview Studio'}
          aria-pressed={codeWorkspaceOpen}
          onClick={onToggleCodeWorkspace}
          onMouseEnter={() => onUpdateToolbarHint('CODE & PREVIEW', 'Inspect compiled HTML/CSS & React TSX, sync mapped AST changes, author Custom/Extension code, and test Live Preview.')}
        >
          <StudioIcon name="code" />
        </button>
        <button
          class={`global-panel-toggle motion-timeline-header-toggle ${motionTimelineOpen ? 'active' : ''}`}
          type="button"
          title={motionTimelineOpen ? 'Close Motion Timeline' : 'Open Motion Timeline'}
          aria-label={motionTimelineOpen ? 'Close Motion Timeline' : 'Open Motion Timeline'}
          aria-pressed={motionTimelineOpen}
          onClick={onToggleMotionTimeline}
          onMouseEnter={() => onUpdateToolbarHint('MOTION TIMELINE', 'Author keyframe animations, scrub live poses on Canvas, apply presets, and compile CSS @keyframes.')}
        >
          <StudioIcon name="motion" />
        </button>
      </div>
    </>
  );
}
