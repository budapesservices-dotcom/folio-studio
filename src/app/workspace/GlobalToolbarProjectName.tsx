import { StudioIcon } from './StudioIcon';

export interface GlobalToolbarProjectNameProps {
  projectName: string;
  projectNameEditing: boolean;
  projectNameDraft: string;
  onStartProjectRename: () => void;
  onProjectNameDraftChange: (value: string) => void;
  onCommitProjectRename: () => void;
  onCancelProjectRename: () => void;
}

export function GlobalToolbarProjectName({
  projectName,
  projectNameEditing,
  projectNameDraft,
  onStartProjectRename,
  onProjectNameDraftChange,
  onCommitProjectRename,
  onCancelProjectRename,
}: GlobalToolbarProjectNameProps) {
  return (
    <div class="global-project-name" title={`${projectName}.flop`}>
      {projectNameEditing ? (
        <input
          class="global-project-rename-input"
          autoFocus
          value={projectNameDraft}
          aria-label="Project name"
          onInput={(event) => onProjectNameDraftChange(event.currentTarget.value)}
          onBlur={onCommitProjectRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
            if (event.key === 'Escape') {
              event.preventDefault();
              onCancelProjectRename();
            }
          }}
        />
      ) : (
        <button
          type="button"
          class="global-project-rename-button"
          title="Rename project"
          onClick={onStartProjectRename}
        >
          <span class="global-project-label">{projectName}</span>
          <span class="global-project-extension">.flop</span>
          <StudioIcon name="edit" />
        </button>
      )}
    </div>
  );
}
