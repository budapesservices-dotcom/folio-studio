import { createPortal, lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useState } from 'preact/hooks';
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
  const [logicPatchOverride, setLogicPatchOverride] = useState<{
    projectId: string;
    scopeId: string;
    transitionId: string;
    patch: PrototypeCustomLogicPatch;
  } | null>(null);
  const readCurrentEdgePatch = useCallback((edgeId: string) => {
    const currentProject = commandClient.getProjectSnapshot?.() ?? project;
    const currentOwner = scopeKind === 'component'
      ? currentProject.components.find((item) => item.id === ownerId)
      : currentProject.pages.find((item) => item.id === ownerId);
    const patch = currentOwner?.prototypeScope?.transitions[edgeId]?.customLogicPatch ?? null;
    return patch ? { projectId: currentProject.metadata.id, patch } : null;
  }, [commandClient, ownerId, project, scopeKind]);
  const openCustomLogic = useCallback((edgeId: string, attachedPatch?: PrototypeCustomLogicPatch) => {
    const latest = readCurrentEdgePatch(edgeId);
    // The edge Inspector already owns the current edge AST. Keep that canonical
    // fragment as a fallback when the workspace-level project snapshot is one
    // render behind the just-committed Native Command update.
    const patch = latest?.patch ?? attachedPatch ?? null;
    setLogicPatchOverride(patch
      ? { projectId: latest?.projectId ?? project.metadata.id, scopeId, transitionId: edgeId, patch }
      : null);
    setLogicProjectionSession((current) => current + 1);
    setLogicEdgeId(edgeId);
  }, [project.metadata.id, readCurrentEdgePatch, scopeId]);
  // Read the edge and its attached raw Logic AST from the same canonical
  // project snapshot. The host props can lag a committed command by one render,
  // which otherwise makes a reopened X-Ray projection disappear despite a saved patch.
  const logicProject = commandClient.getProjectSnapshot?.() ?? project;
  const logicOwner = scopeKind === 'component'
    ? logicProject.components.find((item) => item.id === ownerId)
    : logicProject.pages.find((item) => item.id === ownerId);
  const logicEdge = logicEdgeId ? logicOwner?.prototypeScope?.transitions[logicEdgeId] : undefined;
  const logicPatchOverrideMatches = Boolean(
    logicPatchOverride
    && logicPatchOverride.projectId === logicProject.metadata.id
    && logicPatchOverride.scopeId === scopeId
    && logicPatchOverride.transitionId === logicEdgeId,
  );
  const logicPatch = logicPatchOverrideMatches
    ? logicPatchOverride!.patch
    : logicEdge?.customLogicPatch;
  const updateCustomLogicPatch = useCallback((edgeId: string, patch: PrototypeCustomLogicPatch) => {
    const result = commandClient.updatePrototypeScope(
      scopeKind,
      ownerId,
      { type: 'transition.custom-logic.update', transitionId: edgeId, customLogicPatch: patch },
      'Update edge Custom Logic',
    );
    if (result.status === 'applied') {
      // The workspace host may still hold the previous project prop for this render.
      // Read the canonical store immediately so closing/reopening X-Ray never projects
      // a stale copy of the edge-owned Logic AST.
      const latest = readCurrentEdgePatch(edgeId);
      setLogicPatchOverride({
        projectId: latest?.projectId ?? project.metadata.id,
        scopeId,
        transitionId: edgeId,
        patch: latest?.patch ?? patch,
      });
    }
    return result;
  }, [commandClient, ownerId, project.metadata.id, readCurrentEdgePatch, scopeId, scopeKind]);
  const detachCustomLogic = useCallback((edgeId: string) => {
    const result = commandClient.updatePrototypeScope(
      scopeKind,
      ownerId,
      { type: 'transition.custom-logic.detach', transitionId: edgeId },
      'Detach edge Custom Logic',
    );
    if (result.status === 'applied') {
      setLogicPatchOverride((current) => current?.projectId === project.metadata.id
        && current.scopeId === scopeId
        && current.transitionId === edgeId ? null : current);
    }
    return result;
  }, [commandClient, ownerId, project.metadata.id, scopeId, scopeKind]);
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
    setLogicPatchOverride(null);
    setLogicEdgeId(null);
  }, [project.metadata.id, scopeId]);

  useEffect(() => {
    if (!logicPatch && !logicPatchOverrideMatches) setLogicEdgeId(null);
  }, [logicPatch, logicPatchOverrideMatches]);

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
      {logicEdgeId && (logicEdge || logicPatchOverrideMatches) && logicPatch && typeof document !== 'undefined' && createPortal(
        <Suspense fallback={<div class="prototype-edge-logic-loading" role="status">Loading Custom Logic editor…</div>}>
          <LazyPrototypeEdgeNodeLogicProjection
            key={logicProjectionSession}
            project={logicProject}
            activePageId={activePageId}
            scopeKind={scopeKind}
            ownerId={ownerId}
            transitionId={logicEdgeId}
            projectionSession={logicProjectionSession}
            customLogicPatch={logicPatch}
            commandClient={commandClient}
            onUpdate={(customLogicPatch) => updateCustomLogicPatch(logicEdgeId, customLogicPatch)}
            onDetach={() => detachCustomLogic(logicEdgeId)}
            onClose={() => {
              setLogicEdgeId(null);
              setLogicPatchOverride(null);
            }}
            onNotice={onNotice}
          />
        </Suspense>,
        document.body,
      )}
    </>
  );
}