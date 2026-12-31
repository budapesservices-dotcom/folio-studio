import { createPortal, lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type {
  FolioDocument,
  FolioProject,
  PrototypeCustomLogicPatch,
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
  prototypeMode: 'edit' | 'interact';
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

interface ActivePrototypeLogicProjection {
  projectId: string;
  scopeId: string;
  transitionId: string;
  session: number;
  patch: PrototypeCustomLogicPatch;
}

/** Isolated lazy host for the Prototype Canvas and edge-owned Logic X-Ray. */
export function PrototypeCanvasPhase2Host({
  project,
  activePageId,
  activeEditorId,
  prototypeMode,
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
  const graphMemoryByScopeRef = useRef(graphMemoryByScope);
  graphMemoryByScopeRef.current = graphMemoryByScope;
  const graphUiMemory = graphMemoryByScope[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const updateGraphUiMemory = useCallback((patch: Partial<PrototypeScopeUiMemory>) => {
    const previous = graphMemoryByScopeRef.current;
    const next = updatePrototypeScopeUiMemory(previous, scopeId, patch);
    if (next === previous) return;
    graphMemoryByScopeRef.current = next;
    setGraphMemoryByScope(next);
  }, [scopeId]);
  const sharedViewport = { x: pan.x, y: pan.y, zoom };
  const onSharedViewportChange = useCallback((next: { x: number; y: number; zoom: number }) => {
    onPanChange({ x: next.x, y: next.y });
    onZoomChange(next.zoom);
  }, [onPanChange, onZoomChange]);
  const [logicProjection, setLogicProjection] = useState<ActivePrototypeLogicProjection | null>(null);
  const nextLogicProjectionSessionRef = useRef(0);
  const readCurrentEdgePatch = useCallback((edgeId: string) => {
    const currentProject = commandClient.getProjectSnapshot?.() ?? project;
    const currentOwner = scopeKind === 'component'
      ? currentProject.components.find((item) => item.id === ownerId)
      : currentProject.pages.find((item) => item.id === ownerId);
    const patch = currentOwner?.prototypeScope?.transitions[edgeId]?.customLogicPatch ?? null;
    return { projectId: currentProject.metadata.id, patch };
  }, [commandClient, ownerId, project, scopeKind]);
  const openCustomLogic = useCallback((edgeId: string, attachedPatch?: PrototypeCustomLogicPatch) => {
    const latest = readCurrentEdgePatch(edgeId);
    // Prefer the edge's canonical AST; the inspector fragment is the explicit
    // fallback during the render immediately after a just-committed command.
    const patch = latest.patch ?? attachedPatch ?? null;
    if (!patch) {
      onNotice('Custom Logic tidak lagi terpasang pada transition ini.');
      return;
    }
    nextLogicProjectionSessionRef.current += 1;
    setLogicProjection({
      projectId: latest.projectId,
      scopeId,
      transitionId: edgeId,
      session: nextLogicProjectionSessionRef.current,
      patch,
    });
  }, [onNotice, readCurrentEdgePatch, scopeId]);
  const logicProject = commandClient.getProjectSnapshot?.() ?? project;
  const logicProjectionMatches = Boolean(
    logicProjection
    && logicProjection.projectId === logicProject.metadata.id
    && logicProjection.scopeId === scopeId,
  );
  const logicPatch = logicProjectionMatches ? logicProjection!.patch : null;
  const updateCustomLogicPatch = useCallback((edgeId: string, patch: PrototypeCustomLogicPatch) => {
    const result = commandClient.updatePrototypeScope(
      scopeKind,
      ownerId,
      { type: 'transition.custom-logic.update', transitionId: edgeId, customLogicPatch: patch },
      'Update edge Custom Logic',
    );
    if (result.status === 'applied') {
      const latest = readCurrentEdgePatch(edgeId);
      setLogicProjection((current) => current
        && current.scopeId === scopeId
        && current.transitionId === edgeId
        ? { ...current, projectId: latest.projectId, patch: latest.patch ?? patch }
        : current);
    }
    return result;
  }, [commandClient, ownerId, readCurrentEdgePatch, scopeId, scopeKind]);
  const detachCustomLogic = useCallback((edgeId: string) => {
    const result = commandClient.updatePrototypeScope(
      scopeKind,
      ownerId,
      { type: 'transition.custom-logic.detach', transitionId: edgeId },
      'Detach edge Custom Logic',
    );
    if (result.status === 'applied') {
      setLogicProjection((current) => current?.scopeId === scopeId && current.transitionId === edgeId
        ? null
        : current);
    }
    return result;
  }, [commandClient, ownerId, scopeId, scopeKind]);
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
    setLogicProjection(null);
  }, [project.metadata.id, scopeId]);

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
            prototypeMode={prototypeMode}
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
      {logicProjectionMatches && logicProjection && logicPatch && typeof document !== 'undefined' && createPortal(
        <Suspense fallback={<div class="prototype-edge-logic-loading" role="status">Loading Custom Logic editor…</div>}>
          <LazyPrototypeEdgeNodeLogicProjection
            key={logicProjection.session}
            project={logicProject}
            activePageId={activePageId}
            scopeKind={scopeKind}
            ownerId={ownerId}
            transitionId={logicProjection.transitionId}
            projectionSession={logicProjection.session}
            customLogicPatch={logicPatch}
            commandClient={commandClient}
            onUpdate={(customLogicPatch) => updateCustomLogicPatch(logicProjection.transitionId, customLogicPatch)}
            onDetach={() => detachCustomLogic(logicProjection.transitionId)}
            onClose={() => setLogicProjection(null)}
            onNotice={onNotice}
          />
        </Suspense>,
        document.body,
      )}
    </>
  );
}