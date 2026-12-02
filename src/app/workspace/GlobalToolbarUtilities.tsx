import { StudioIcon } from './StudioIcon';

export interface GlobalToolbarUtilitiesProps {
  studioTheme: 'dark' | 'light';
  projectLibraryOpen: boolean;
  templateStudioOpen?: boolean;
  shortcutsModalOpen: boolean;
  isHydrating: boolean;
  onOpenProjectLibrary?: () => void;
  onOpenSaveAsTemplate?: () => void;
  onToggleStudioTheme: () => void;
  onOpenShortcutsModal: () => void;
  onEnterFullscreen: () => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
}

export function GlobalToolbarUtilities({
  studioTheme,
  projectLibraryOpen,
  templateStudioOpen = false,
  shortcutsModalOpen,
  isHydrating,
  onOpenProjectLibrary,
  onOpenSaveAsTemplate,
  onToggleStudioTheme,
  onOpenShortcutsModal,
  onEnterFullscreen,
  onUpdateToolbarHint,
}: GlobalToolbarUtilitiesProps) {
  return (
    <div class="global-panel-group" role="group" aria-label="Utilities">
      {onOpenSaveAsTemplate && (
        <button
          class={`global-panel-toggle template-studio-header-toggle ${templateStudioOpen ? 'active' : ''}`}
          type="button"
          data-testid="toolbar-save-as-template-btn"
          title="Save as Template & Admin Template Library"
          aria-label="Save as Template"
          aria-haspopup="dialog"
          aria-expanded={templateStudioOpen}
          onClick={onOpenSaveAsTemplate}
          disabled={isHydrating}
          onMouseEnter={() =>
            onUpdateToolbarHint(
              'TEMPLATE STUDIO',
              'Extract native pages, components, canvas selections, animations, or bundles into Private & Official templates.',
            )
          }
        >
          <StudioIcon name="templates" />
        </button>
      )}
      {onOpenProjectLibrary && (
        <button
          class={`global-panel-toggle project-library-header-toggle ${projectLibraryOpen ? 'active' : ''}`}
          type="button"
          data-testid="toolbar-project-library-btn"
          title="Local Project Library (Free Offline Storage)"
          aria-label="Local Project Library"
          aria-haspopup="dialog"
          aria-expanded={projectLibraryOpen}
          onClick={onOpenProjectLibrary}
          disabled={isHydrating}
          onMouseEnter={() =>
            onUpdateToolbarHint(
              'PROJECT LIBRARY',
              'Manage, snapshot, open, and export local Folio projects saved offline in browser storage.',
            )
          }
        >
          <StudioIcon name="folder" />
        </button>
      )}
      <button
        class={`global-panel-toggle studio-theme-toggle ${studioTheme === 'light' ? 'active' : ''}`}
        type="button"
        title={studioTheme === 'dark' ? 'Switch to Light Workstation theme' : 'Switch to Dark Graphite theme'}
        aria-label={studioTheme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
        aria-pressed={studioTheme === 'light'}
        onClick={onToggleStudioTheme}
        onMouseEnter={() =>
          onUpdateToolbarHint(
            'STUDIO THEME',
            studioTheme === 'dark'
              ? 'Switch workspace chrome to Light Workstation mode.'
              : 'Switch workspace chrome to Dark Graphite mode.',
          )
        }
      >
        <StudioIcon name={studioTheme === 'dark' ? 'sun' : 'moon'} />
      </button>
      <button
        class={`global-panel-toggle shortcuts-header-toggle ${shortcutsModalOpen ? 'active' : ''}`}
        type="button"
        title="Keyboard Shortcuts (?)"
        aria-label="Keyboard Shortcuts"
        aria-haspopup="dialog"
        aria-expanded={shortcutsModalOpen}
        onClick={onOpenShortcutsModal}
        disabled={isHydrating}
        onMouseEnter={() =>
          onUpdateToolbarHint(
            'KEYBOARD SHORTCUTS',
            'View all available keyboard shortcuts grouped by workspace and action.',
            ['KEY: ?', 'CTRL/CMD + /'],
          )
        }
      >
        <StudioIcon name="keyboard" />
      </button>
      <button
        class="global-panel-toggle fullscreen-toggle"
        type="button"
        title="Toggle fullscreen"
        aria-label="Toggle fullscreen"
        onClick={onEnterFullscreen}
        onMouseEnter={() => onUpdateToolbarHint('FULLSCREEN', 'Enter or exit browser fullscreen mode.')}
      >
        <StudioIcon name="fullscreen" />
      </button>
    </div>
  );
}
