import { lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useState } from 'preact/hooks';
import type {
  FolioProject,
  PrototypeScopeKind,
} from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { EditorTarget } from '../editorContext';
import {
  DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
  readPrototypeScopeUiMemory,
  updatePrototypeScopeUiMemory,
  type PrototypeScopeUiMemory,
} from './prototypeScopeUiMemory';

const LazyPrototypeCanvasWorkspace = lazy(() =>
  import('./PrototypeCanvasWorkspace').then((module) => ({ default: module.PrototypeCanvasWorkspace })),
);
const LazyPrototypeEdgeNodeLogicProjection = lazy(() =>
  import('./PrototypeEdgeNodeLogicProjection').then((module) => ({ default: module.PrototypeEdgeNodeLogicProjection })),
);

export interface PrototypeCanvasPhase2HostProps {
  project: FolioProject;
  activePageId: string;
  activeEditorId: EditorTarget;
  editingComponentId?: string | null;
  previewStateId?: string | null;
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onSelectStatePreview?: (scopeId: string, stateId: string) => void;
  onNotice: (message: string) => void;
  zoom: number;
  pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  onZoomChange: (zoom: number) => void;
}

/** Isolated lazy host for the Prototype Canvas and edge-owned Logic X-Ray. */
export function PrototypeCanvasPhase2Host({
  project,
  activePageId,
  activeEditorId,
  editingComponentId,
  previewStateId,
  commandClient,
  onClose,
  onSelectStatePreview,
  onNotice,
  zoom,
  pan,
  onPanChange,
  onZoomChange,
}: PrototypeCanvasPhase2HostProps) {
  const componentOwner = activeEditorId === 'component' && editingComponentId
    ? project.components.find((item) => item.id === editingComponentId)
    : undefined;
  const pageOwner = project.pages.find((item) => item.id === activePageId);
  const owner = componentOwner ?? pageOwner;
  const scopeKind: PrototypeScopeKind = componentOwner ? 'component' : 'page';
  const ownerId = owner?.id ?? activePageId;
  const scopeId = `${scopeKind}:${ownerId}`;
  const [graphMemoryByScope, setGraphMemoryByScope] = useState(readPrototypeScopeUiMemory);
  const graphUiMemory = graphMemoryByScope[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const updateGraphUiMemory = useCallback((patch: Partial<PrototypeScopeUiMemory>) =>
    setGraphMemoryByScope((current) => updatePrototypeScopeUiMemory(current, scopeId, patch)), [scopeId]);
  const sharedViewport = { x: pan.x, y: pan.y, zoom };
  const onSharedViewportChange = useCallback((next: { x: number; y: number; zoom: number }) => {
    onPanChange({ x: next.x, y: next.y });
    onZoomChange(next.zoom);
  }, [onPanChange, onZoomChange]);
  const [logicEdgeId, setLogicEdgeId] = useState<string | null>(null);
  const logicEdge = logicEdgeId ? owner?.prototypeScope?.transitions[logicEdgeId] : undefined;
  const nodes = owner?.document.nodes.map((node) => ({
    id: node.id,
    name: node.name,
    type: node.type,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    supportsFill: 'style' in node && 'fill' in node.style,
    overlay: node.overlay === true,
  })) ?? [];

  useEffect(() => {
    if (!logicEdge?.customLogicPatch) setLogicEdgeId(null);
  }, [scopeId, logicEdge?.customLogicPatch]);

  return (
    <>
      <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
        <LazyPrototypeCanvasWorkspace
          key={scopeId}
          scopeId={scopeId}
          scopeKind={scopeKind}
          ownerId={ownerId}
          activePageId={activePageId}
          pages={project.pages.map((page) => ({ id: page.id, name: page.name }))}
          scope={owner?.prototypeScope}
          previewStateId={previewStateId}
          sharedViewport={sharedViewport}
          onSharedViewportChange={onSharedViewportChange}
          uiMemory={graphUiMemory}
          onUiMemoryChange={updateGraphUiMemory}
          nodes={nodes}
          commandClient={commandClient}
          onClose={onClose}
          onOpenCustomLogic={setLogicEdgeId}
          onSelectStatePreview={(stateId) => onSelectStatePreview?.(scopeId, stateId)}
        />
      </Suspense>
      {logicEdgeId && logicEdge?.customLogicPatch && (
        <Suspense fallback={<div class="prototype-edge-logic-loading" role="status">Loading Custom Logic editor…</div>}>
          <LazyPrototypeEdgeNodeLogicProjection
            project={project}
            activePageId={activePageId}
            scopeKind={scopeKind}
            ownerId={ownerId}
            transitionId={logicEdgeId}
            customLogicPatch={logicEdge.customLogicPatch}
            commandClient={commandClient}
            onUpdate={(customLogicPatch) => commandClient.updatePrototypeScope(
              scopeKind,
              ownerId,
              { type: 'transition.custom-logic.update', transitionId: logicEdgeId, customLogicPatch },
              'Update edge Custom Logic',
            )}
            onDetach={() => commandClient.updatePrototypeScope(
              scopeKind,
              ownerId,
              { type: 'transition.custom-logic.detach', transitionId: logicEdgeId },
              'Detach edge Custom Logic',
            )}
            onClose={() => setLogicEdgeId(null)}
            onNotice={onNotice}
          />
        </Suspense>
      )}
    </>
  );
}
