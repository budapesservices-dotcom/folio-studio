import { lazy, Suspense } from 'preact/compat';
import type { EditorTarget } from '../editorContext';
import type { FolioDocument, FolioProject } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';

const LazyPrototypeCanvasPhase2Host = lazy(() =>
  import('./PrototypeCanvasPhase2Host').then((module) => ({ default: module.PrototypeCanvasPhase2Host })),
);

export interface PrototypeCanvasOverlayProps {
  project: FolioProject;
  activePageId: string;
  activeEditorId: EditorTarget;
  editingComponentId?: string | null;
  /** Current Main / Component Canvas document used as the visual source for Prototype artboards. */
  sourceDocument?: FolioDocument | null;
  previewStateId?: string | null;
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onSelectStatePreview?: (scopeId: string, stateId: string) => void;
  onNotice: (message: string) => void;
}

export interface PrototypeCanvasOverlayCameraProps {
  zoom: number;
  pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  onZoomChange: (zoom: number) => void;
}

/** Lazy Prototype controls mounted inside the active Canvas stage, sharing its camera and input. */
export function PrototypeCanvasOverlay(
  props: PrototypeCanvasOverlayProps & PrototypeCanvasOverlayCameraProps,
) {
  return (
    <div class="prototype-canvas-overlay-host" data-testid="prototype-canvas-overlay-host">
      <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
        <LazyPrototypeCanvasPhase2Host
          project={props.project}
          activePageId={props.activePageId}
          activeEditorId={props.activeEditorId}
          editingComponentId={props.editingComponentId}
          sourceDocument={props.sourceDocument}
          previewStateId={props.previewStateId}
          commandClient={props.commandClient}
          onClose={props.onClose}
          onSelectStatePreview={props.onSelectStatePreview}
          onNotice={props.onNotice}
          zoom={props.zoom}
          pan={props.pan}
          onPanChange={props.onPanChange}
          onZoomChange={props.onZoomChange}
        />
      </Suspense>
    </div>
  );
}
