import { lazy, Suspense } from 'preact/compat';
import type { EditorTarget } from '../editorContext';
import type { FolioProject } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';

const LazyPrototypeCanvasPhase2Host = lazy(() =>
  import('./PrototypeCanvasPhase2Host').then((module) => ({ default: module.PrototypeCanvasPhase2Host })),
);

export interface PrototypeCanvasDockProps {
  project: FolioProject;
  activePageId: string;
  activeEditorId: EditorTarget;
  editingComponentId?: string | null;
  previewStateId?: string | null;
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onSelectStatePreview?: (scopeId: string, stateId: string) => void;
  onNotice: (message: string) => void;
}

/** Lazy Prototype editor mounted inside the active Canvas workspace, never as a floating tab. */
export function PrototypeCanvasDock(props: PrototypeCanvasDockProps) {
  return (
    <div class="prototype-canvas-dock-pane" data-testid="prototype-canvas-dock-pane">
      <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
        <LazyPrototypeCanvasPhase2Host
          project={props.project}
          activePageId={props.activePageId}
          activeEditorId={props.activeEditorId}
          editingComponentId={props.editingComponentId}
          previewStateId={props.previewStateId}
          commandClient={props.commandClient}
          onClose={props.onClose}
          onSelectStatePreview={props.onSelectStatePreview}
          onNotice={props.onNotice}
        />
      </Suspense>
    </div>
  );
}
