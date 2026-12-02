import type { JSX, RefObject } from 'preact';
import type { CanvasToolId } from '../../core/tools/operationContract';
import type { GlobalToolbarMenuActions, TopMenuId } from './GlobalToolbar';

export const TOOLS_MENU_ITEMS: ReadonlyArray<{ id: CanvasToolId; label: string; shortcut: string }> = [
  { id: 'select', label: 'Select', shortcut: 'V' },
  { id: 'direct-selection', label: 'Direct Selection', shortcut: 'A' },
  { id: 'frame', label: 'Frame', shortcut: 'F' },
  { id: 'draw-rect', label: 'Rectangle', shortcut: 'R' },
  { id: 'draw-ellipse', label: 'Ellipse', shortcut: 'O' },
  { id: 'draw-text', label: 'Text', shortcut: 'T' },
  { id: 'pen', label: 'Pen', shortcut: 'P' },
  { id: 'curvature', label: 'Curvature', shortcut: 'U' },
  { id: 'shape-builder', label: 'Shape Builder', shortcut: 'Shift+M' },
  { id: 'hand', label: 'Hand', shortcut: 'H' },
];

export interface GlobalToolbarMenusProps {
  isHydrating: boolean;
  openMenu: TopMenuId | null;
  menuActions: GlobalToolbarMenuActions;
  menuBarRef: RefObject<HTMLDivElement>;
  projectFileInputRef: RefObject<HTMLInputElement>;
  pagesRackOpen: boolean;
  componentRackOpen: boolean;
  tokensRackOpen: boolean;
  layersVisible: boolean;
  inspectorVisible: boolean;
  nodeLogicOpen: boolean;
  animationWorkspaceOpen: boolean;
  codeWorkspaceOpen: boolean;
  onToggleMenu: (menu: TopMenuId) => void;
  onCloseMenus: () => void;
  onRunMenuAction: (action: () => void) => void;
  onRequestNewProject?: () => void;
  onOpenProjectPicker: () => void;
  onProjectFileInputChange: (event: JSX.TargetedEvent<HTMLInputElement, Event>) => void | Promise<void>;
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
  onTogglePagesRack: () => void;
  onToggleComponentRack: () => void;
  onToggleTokensRack: () => void;
  onToggleLayersVisible: () => void;
  onToggleInspectorVisible: () => void;
  onToggleNodeLogic: () => void;
  onToggleAnimationWorkspace: () => void;
  onToggleCodeWorkspace: () => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
}

export function GlobalToolbarMenus({
  isHydrating,
  openMenu,
  menuActions,
  menuBarRef,
  projectFileInputRef,
  pagesRackOpen,
  componentRackOpen,
  tokensRackOpen,
  layersVisible,
  inspectorVisible,
  nodeLogicOpen,
  animationWorkspaceOpen,
  codeWorkspaceOpen,
  onToggleMenu,
  onCloseMenus,
  onRunMenuAction,
  onRequestNewProject,
  onOpenProjectPicker,
  onProjectFileInputChange,
  onExportCurrentProject,
  onExportCurrentProjectArchive,
  onOpenProjectLibrary,
  onOpenSaveAsTemplate,
  onOpenAdminTemplateLibrary,
  onExportActiveCanvasSvg,
  onExportActiveCanvasPng,
  onOpenMotionExport,
  onResetWindowLayout,
  onOpenShortcutsModal,
  onOpenDiagnosticsModal,
  onTogglePagesRack,
  onToggleComponentRack,
  onToggleTokensRack,
  onToggleLayersVisible,
  onToggleInspectorVisible,
  onToggleNodeLogic,
  onToggleAnimationWorkspace,
  onToggleCodeWorkspace,
  onUpdateToolbarHint,
}: GlobalToolbarMenusProps) {
  return (
    <div class="global-menu-items" ref={menuBarRef}>
      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'file'}
          onClick={() => onToggleMenu('file')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'file') onToggleMenu('file');
            onUpdateToolbarHint('FILE', 'Create, open, or export native .flop projects.');
          }}
        >
          File
        </button>
        {openMenu === 'file' && (
          <div class="global-menu-dropdown" role="menu" aria-label="File menu">
            {onRequestNewProject && (
              <button
                type="button"
                role="menuitem"
                data-testid="file-new-project-btn"
                onClick={() => onRunMenuAction(onRequestNewProject)}
                disabled={isHydrating}
              >
                New Project…
              </button>
            )}
            <button type="button" role="menuitem" onClick={onOpenProjectPicker} disabled={isHydrating}>
              Open Project…
            </button>
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onExportCurrentProject)} disabled={isHydrating}>
              Export Project (.flop)
            </button>
            {onExportCurrentProjectArchive && (
              <button
                type="button"
                role="menuitem"
                data-testid="file-export-archive-btn"
                onClick={() => onRunMenuAction(onExportCurrentProjectArchive)}
                disabled={isHydrating}
              >
                Export Archive (.flop ZIP)
              </button>
            )}
            {onOpenProjectLibrary && (
              <>
                <div class="global-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="file-project-library-btn"
                  onClick={() => onRunMenuAction(onOpenProjectLibrary)}
                  disabled={isHydrating}
                >
                  Local Project Library…
                </button>
              </>
            )}
            {(onOpenSaveAsTemplate || onOpenAdminTemplateLibrary) && (
              <>
                <div class="global-menu-divider" role="separator" />
                {onOpenSaveAsTemplate && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="file-save-as-template-btn"
                    onClick={() => onRunMenuAction(onOpenSaveAsTemplate)}
                    disabled={isHydrating}
                  >
                    Save as Template…
                  </button>
                )}
                {onOpenAdminTemplateLibrary && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="file-admin-template-library-btn"
                    onClick={() => onRunMenuAction(onOpenAdminTemplateLibrary)}
                    disabled={isHydrating}
                  >
                    Admin Template Library…
                  </button>
                )}
              </>
            )}
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onExportActiveCanvasSvg)} disabled={isHydrating}>
              Export SVG
            </button>
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onExportActiveCanvasPng)} disabled={isHydrating}>
              Export PNG (2×)
            </button>
            {onOpenMotionExport && (
              <>
                <div class="global-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="file-export-animation-btn"
                  onClick={() => onRunMenuAction(onOpenMotionExport)}
                  disabled={isHydrating}
                >
                  Export Animation (MP4, MOV, GIF)…
                </button>
              </>
            )}
          </div>
        )}
        <input
          ref={projectFileInputRef}
          type="file"
          accept=".flop,application/vnd.folio.project+json,application/zip"
          aria-label="Choose a FOLIO project file"
          hidden
          onChange={onProjectFileInputChange}
        />
      </div>

      <span class="global-menu-separator" aria-hidden="true">|</span>

      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'edit'}
          onClick={() => onToggleMenu('edit')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'edit') onToggleMenu('edit');
            onUpdateToolbarHint('EDIT', 'History, clipboard, grouping, masking, and selection commands.');
          }}
        >
          Edit
        </button>
        {openMenu === 'edit' && (
          <div class="global-menu-dropdown" role="menu" aria-label="Edit menu">
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canUndo} onClick={() => onRunMenuAction(menuActions.onUndo)}>
              <span>Undo</span>
              <kbd class="global-menu-shortcut">Ctrl+Z</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canRedo} onClick={() => onRunMenuAction(menuActions.onRedo)}>
              <span>Redo</span>
              <kbd class="global-menu-shortcut">Ctrl+Shift+Z</kbd>
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.hasSelection} onClick={() => onRunMenuAction(menuActions.onCut)}>
              <span>Cut</span>
              <kbd class="global-menu-shortcut">Ctrl+X</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.hasSelection} onClick={() => onRunMenuAction(menuActions.onCopy)}>
              <span>Copy</span>
              <kbd class="global-menu-shortcut">Ctrl+C</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.hasClipboard} onClick={() => onRunMenuAction(menuActions.onPaste)}>
              <span>Paste</span>
              <kbd class="global-menu-shortcut">Ctrl+V</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.hasSelection} onClick={() => onRunMenuAction(menuActions.onDuplicate)}>
              <span>Duplicate</span>
              <kbd class="global-menu-shortcut">Ctrl+D</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating} onClick={() => onRunMenuAction(menuActions.onSelectAll)}>
              <span>Select All</span>
              <kbd class="global-menu-shortcut">Ctrl+A</kbd>
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canGroup} onClick={() => onRunMenuAction(menuActions.onGroup)}>
              <span>Group Layers</span>
              <kbd class="global-menu-shortcut">Ctrl+G</kbd>
            </button>
            {menuActions.onCombine && (
              <button
                type="button"
                role="menuitem"
                data-testid="edit-combine-objects-btn"
                disabled={isHydrating || !menuActions.canCombine}
                onClick={() => onRunMenuAction(menuActions.onCombine!)}
              >
                Render to SVG
              </button>
            )}
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canUngroup} onClick={() => onRunMenuAction(menuActions.onUngroup)}>
              <span>Ungroup Layers</span>
              <kbd class="global-menu-shortcut">Ctrl+Shift+G</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canMask} onClick={() => onRunMenuAction(menuActions.onCreateMask)}>
              <span>Create Clipping Mask</span>
              <kbd class="global-menu-shortcut">Ctrl+M</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.canUnmask} onClick={() => onRunMenuAction(menuActions.onRemoveMask)}>
              <span>Remove Clipping Mask</span>
              <kbd class="global-menu-shortcut">Ctrl+Shift+M</kbd>
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" disabled={isHydrating || !menuActions.hasSelection} onClick={() => onRunMenuAction(menuActions.onDelete)}>
              <span>Delete</span>
              <kbd class="global-menu-shortcut">Del</kbd>
            </button>
          </div>
        )}
      </div>

      <span class="global-menu-separator" aria-hidden="true">|</span>

      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'view'}
          onClick={() => onToggleMenu('view')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'view') onToggleMenu('view');
            onUpdateToolbarHint('VIEW', 'Workspace display, panels, zoom and window layout controls.');
          }}
        >
          View
        </button>
        {openMenu === 'view' && (
          <div class="global-menu-dropdown" role="menu" aria-label="View menu">
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(menuActions.onZoomIn)}>
              <span>Zoom In</span>
              <kbd class="global-menu-shortcut">+</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(menuActions.onZoomOut)}>
              <span>Zoom Out</span>
              <kbd class="global-menu-shortcut">−</kbd>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(menuActions.onZoomReset)}>
              <span>Reset Zoom (100%)</span>
              <kbd class="global-menu-shortcut">100%</kbd>
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(onToggleLayersVisible)}>
              <span><span class="global-menu-check">{layersVisible ? '✓' : ''}</span>Layers Sidebar</span>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(onToggleInspectorVisible)}>
              <span><span class="global-menu-check">{inspectorVisible ? '✓' : ''}</span>Inspector Panel</span>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(onToggleNodeLogic)}>
              <span><span class="global-menu-check">{nodeLogicOpen ? '✓' : ''}</span>Node Logic Workspace</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="global-menu-item-with-shortcut"
              data-testid="view-animation-workspace-btn"
              onClick={() => onRunMenuAction(onToggleAnimationWorkspace)}
            >
              <span><span class="global-menu-check">{animationWorkspaceOpen ? '✓' : ''}</span>Animation Workspace</span>
            </button>
            <button type="button" role="menuitem" class="global-menu-item-with-shortcut" onClick={() => onRunMenuAction(onToggleCodeWorkspace)}>
              <span><span class="global-menu-check">{codeWorkspaceOpen ? '✓' : ''}</span>Code &amp; Preview Studio</span>
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onResetWindowLayout)}>
              Reset Window Layout
            </button>
          </div>
        )}
      </div>

      <span class="global-menu-separator" aria-hidden="true">|</span>

      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'tools'}
          onClick={() => onToggleMenu('tools')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'tools') onToggleMenu('tools');
            onUpdateToolbarHint('TOOLS', 'Switch canvas tools and invoke vector pathfinder or transform operations.');
          }}
        >
          Tools
        </button>
        {openMenu === 'tools' && (
          <div class="global-menu-dropdown" role="menu" aria-label="Tools menu">
            {TOOLS_MENU_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                class="global-menu-item-with-shortcut"
                disabled={isHydrating}
                onClick={() => onRunMenuAction(() => menuActions.onSelectTool(item.id))}
              >
                <span>
                  <span class="global-menu-check">{menuActions.activeToolId === item.id ? '✓' : ''}</span>
                  {item.label}
                </span>
                <kbd class="global-menu-shortcut">{item.shortcut}</kbd>
              </button>
            ))}
            <div class="global-menu-divider" role="separator" />
            {menuActions.onCombine && (
              <button
                type="button"
                role="menuitem"
                data-testid="tools-combine-objects-btn"
                disabled={isHydrating || !menuActions.canCombine}
                onClick={() => onRunMenuAction(menuActions.onCombine!)}
              >
                Render to SVG
              </button>
            )}
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.canPathfinder} onClick={() => onRunMenuAction(() => menuActions.onPathfinder('unite'))}>
              Pathfinder: Unite
            </button>
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.canPathfinder} onClick={() => onRunMenuAction(() => menuActions.onPathfinder('subtract'))}>
              Pathfinder: Subtract
            </button>
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.canPathfinder} onClick={() => onRunMenuAction(() => menuActions.onPathfinder('intersect'))}>
              Pathfinder: Intersect
            </button>
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.canPathfinder} onClick={() => onRunMenuAction(() => menuActions.onPathfinder('exclude'))}>
              Pathfinder: Exclude
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.canConvertToPath} onClick={() => onRunMenuAction(menuActions.onConvertToPath)}>
              Convert to Path
            </button>
            <button type="button" role="menuitem" disabled={isHydrating || !menuActions.hasSelection} onClick={() => onRunMenuAction(menuActions.onRotate90)}>
              Rotate +90°
            </button>
          </div>
        )}
      </div>

      <span class="global-menu-separator" aria-hidden="true">|</span>

      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'option'}
          onClick={() => onToggleMenu('option')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'option') onToggleMenu('option');
            onUpdateToolbarHint('OPTION', 'Design token themes, workspace racks, and layout preferences.');
          }}
        >
          Option
        </button>
        {openMenu === 'option' && (
          <div class="global-menu-dropdown" role="menu" aria-label="Option menu">
            <div class="global-menu-section-label">Design Token Theme</div>
            {menuActions.themes.map((theme) => (
              <button
                key={theme.id}
                type="button"
                role="menuitem"
                disabled={isHydrating}
                onClick={() => onRunMenuAction(() => menuActions.onSelectTheme(theme.id))}
              >
                <span class="global-menu-check">{menuActions.activeThemeId === theme.id ? '✓' : ''}</span>
                {theme.name}
              </button>
            ))}
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onToggleTokensRack)}>
              <span class="global-menu-check">{tokensRackOpen ? '✓' : ''}</span>
              Design Tokens Rack
            </button>
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onTogglePagesRack)}>
              <span class="global-menu-check">{pagesRackOpen ? '✓' : ''}</span>
              Pages Rack
            </button>
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onToggleComponentRack)}>
              <span class="global-menu-check">{componentRackOpen ? '✓' : ''}</span>
              Component Rack
            </button>
            <div class="global-menu-divider" role="separator" />
            <button type="button" role="menuitem" onClick={() => onRunMenuAction(onResetWindowLayout)}>
              Reset Window Layout
            </button>
          </div>
        )}
      </div>

      <span class="global-menu-separator" aria-hidden="true">|</span>

      <div class="global-menu-entry">
        <button
          type="button"
          class="global-menu-item menu-trigger"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'help'}
          onClick={() => onToggleMenu('help')}
          onMouseEnter={() => {
            if (openMenu !== null && openMenu !== 'help') onToggleMenu('help');
            onUpdateToolbarHint('HELP', 'Open the categorized Keyboard Shortcuts cheat sheet.', ['KEY: ?', 'CTRL/CMD + /']);
          }}
        >
          Help
        </button>
        {openMenu === 'help' && (
          <div class="global-menu-dropdown" role="menu" aria-label="Help menu">
            <button
              type="button"
              role="menuitem"
              class="global-menu-item-with-shortcut"
              onClick={onOpenShortcutsModal}
              disabled={isHydrating}
            >
              <span>Keyboard Shortcuts</span>
              <kbd class="global-menu-shortcut">?</kbd>
            </button>
            {onOpenDiagnosticsModal && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onCloseMenus();
                  onOpenDiagnosticsModal();
                }}
                disabled={isHydrating}
              >
                Scene Profiler &amp; Health
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
