import { createPortal, lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useState } from 'preact/hooks';
import type {
  FolioDocument,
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
  sourceDocument?: FolioDocument | null;
  previewStateId?: string | null;
  selectedNodeIds?: readonly string[];
  onSelectNode?: (nodeId: string) => void;
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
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
  sourceDocument,
  previewStateId,
  selectedNodeIds = [],
  onSelectNode,
  commandClient,
  onClose,
  onNotice,
  zoom,
  pan,
  onPanChange,
  onZoomChange,
}: PrototypeCanvasPhase2HostProps) {
  const componentOwner = activeEditorId === 'component' && editingComponentId
    ? project.components.find((item) => item.id === editingComponentId)
    : undefined;
  const pageOwner = activeEditorId === 'component'
    ? undefined
    : project.pages.find((item) => item.id === activePageId);
  const owner = activeEditorId === 'component' ? componentOwner : pageOwner;
  const scopeKind: PrototypeScopeKind = activeEditorId === 'component' ? 'component' : 'page';
  const ownerId = owner?.id ?? '';
  const scopeId = owner ? `${scopeKind}:${owner.id}` : `${scopeKind}:unavailable`;
  const sourceCanvasDocument = activeEditorId === 'component'
    ? (sourceDocument ?? owner?.document ?? null)
    : (owner?.document ?? null);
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
  const [logicProjectionSession, setLogicProjectionSession] = useState(0);
  const openCustomLogic = useCallback((edgeId: string) => {
    setLogicProjectionSession((current) => current + 1);
    setLogicEdgeId(edgeId);
  }, []);
  const logicEdge = logicEdgeId ? owner?.prototypeScope?.transitions[logicEdgeId] : undefined;
  const nodes = sourceCanvasDocument?.nodes.map((node) => ({
    id: node.id,
    name: node.name,
    type: node.type,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    rotation: node.rotation,
    opacity: node.opacity,
    supportsFill: 'style' in node && 'fill' in node.style,
    overlay: node.overlay === true,
  })) ?? [];

  useEffect(() => {
    if (!logicEdge?.customLogicPatch) setLogicEdgeId(null);
  }, [scopeId, logicEdge?.customLogicPatch]);

  return (
    <>
      {owner && sourceCanvasDocument ? (
        <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
          <LazyPrototypeCanvasWorkspace
            key={scopeId}
            scopeId={scopeId}
            scopeKind={scopeKind}
            ownerId={ownerId}
            activePageId={activePageId}
            pages={project.pages.map((page) => ({ id: page.id, name: page.name }))}
            document={sourceCanvasDocument}
            workspace={scopeKind === 'component' ? 'component' : 'main'}
            components={project.components}
            assets={project.assets}
            designTokens={project.designTokens}
            scope={owner.prototypeScope}
            previewStateId={previewStateId}
            selectedNodeIds={selectedNodeIds}
            onSelectNode={onSelectNode}
            sharedViewport={sharedViewport}
            onSharedViewportChange={onSharedViewportChange}
            uiMemory={graphUiMemory}
            onUiMemoryChange={updateGraphUiMemory}
            nodes={nodes}
            commandClient={commandClient}
            onClose={onClose}
            onOpenCustomLogic={openCustomLogic}
          />
        </Suspense>
      ) : (
        <div class="prototype-canvas-context-error" role="status" data-testid="prototype-canvas-context-error">
          {activeEditorId === 'component'
            ? 'Prototype Canvas perlu Component Master yang aktif. Buka atau simpan Master Component terlebih dahulu.'
            : 'Prototype Canvas tidak dapat menemukan Page aktif.'}
        </div>
      )}
      {logicEdgeId && logicEdge?.customLogicPatch && typeof document !== 'undefined' && createPortal(
        <Suspense fallback={<div class="prototype-edge-logic-loading" role="status">Loading Custom Logic editor…</div>}>
          <LazyPrototypeEdgeNodeLogicProjection
            key={logicProjectionSession}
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
        </Suspense>,
        document.body,
      )}
    </>
  );
}