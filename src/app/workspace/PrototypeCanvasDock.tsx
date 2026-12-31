import { createPortal, lazy, Suspense } from 'preact/compat';
import { useLayoutEffect, useState } from 'preact/hooks';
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
  selectedNodeIds?: readonly string[];
  onSelectNode?: (nodeId: string) => void;
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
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
  props: PrototypeCanvasOverlayProps & PrototypeCanvasOverlayCameraProps & { prototypeMode: 'edit' | 'interact' },
) {
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const appShell = document.querySelector<HTMLElement>('.app-shell');
    if (appShell) setPortalTarget(appShell);
  }, []);

  if (!portalTarget) return null;

  return createPortal(
    <div class="prototype-canvas-overlay-host" data-testid="prototype-canvas-overlay-host">
      <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
        <LazyPrototypeCanvasPhase2Host
          project={props.project}
          activePageId={props.activePageId}
          activeEditorId={props.activeEditorId}
          prototypeMode={props.prototypeMode}
          editingComponentId={props.editingComponentId}
          sourceDocument={props.sourceDocument}
          previewStateId={props.previewStateId}
          selectedNodeIds={props.selectedNodeIds}
          onSelectNode={props.onSelectNode}
          commandClient={props.commandClient}
          onClose={props.onClose}
          onNotice={props.onNotice}
          zoom={props.zoom}
          pan={props.pan}
          onPanChange={props.onPanChange}
          onZoomChange={props.onZoomChange}
        />
      </Suspense>
    </div>,
    portalTarget,
  );
}