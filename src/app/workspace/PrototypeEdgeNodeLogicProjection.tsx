import { useMemo } from 'preact/hooks';
import type { FolioProject, LogicGraph, PrototypeCustomLogicPatch, PrototypeScopeKind } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { NodeLogicOwnerContext } from './nodeLogic/ownership';
import NodeLogicWorkspace from './NodeLogicWorkspace';
import './PrototypeCanvasWorkspace.css';

interface PrototypeEdgeNodeLogicProjectionProps {
  project: FolioProject;
  activePageId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  transitionId: string;
  customLogicPatch: PrototypeCustomLogicPatch;
  commandClient: MainCanvasCommandClient;
  onUpdate: (patch: PrototypeCustomLogicPatch) => void;
  onDetach: () => void;
  onClose: () => void;
  onNotice: (message: string) => void;
}

function stableProjectionId(scopeKind: PrototypeScopeKind, ownerId: string, transitionId: string): string {
  const value = `${scopeKind}:${ownerId}:${transitionId}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `prototype-edge-${(hash >>> 0).toString(36)}`;
}

export function PrototypeEdgeNodeLogicProjection({
  project,
  activePageId,
  scopeKind,
  ownerId,
  transitionId,
  customLogicPatch,
  commandClient,
  onUpdate,
  onDetach,
  onClose,
  onNotice,
}: PrototypeEdgeNodeLogicProjectionProps) {
  const graphId = stableProjectionId(scopeKind, ownerId, transitionId);
  const ownerContext: NodeLogicOwnerContext = scopeKind === 'component'
    ? { scope: 'component', componentId: ownerId }
    : { scope: 'page', pageId: ownerId };

  const projectionGraph = useMemo<LogicGraph>(() => ({
    id: graphId,
    name: `Transition Logic · ${transitionId}`,
    scope: scopeKind,
    targetId: ownerId,
    nodes: customLogicPatch.nodes,
    connections: customLogicPatch.connections,
    createdAt: project.metadata.createdAt,
    updatedAt: project.metadata.updatedAt,
  }), [
    graphId,
    ownerId,
    project.metadata.createdAt,
    project.metadata.updatedAt,
    scopeKind,
    transitionId,
    customLogicPatch.nodes,
    customLogicPatch.connections,
  ]);

  const projectedProject = useMemo<FolioProject>(() => ({
    ...project,
    logicGraphs: [
      ...project.logicGraphs.filter((graph) => graph.id !== graphId),
      projectionGraph,
    ],
  }), [project, graphId, projectionGraph]);

  const projectedCommandClient = useMemo(() => new Proxy(commandClient, {
    get(target, property) {
      if (property === 'updateLogicGraph') {
        return (nextGraph: LogicGraph, description?: string) => {
          if (nextGraph.id !== graphId) return target.updateLogicGraph(nextGraph, description);
          const ids = new Set(nextGraph.nodes.map((node) => node.id));
          onUpdate({
            ...customLogicPatch,
            preservedRawGraph: true,
            nodes: nextGraph.nodes,
            connections: nextGraph.connections,
            guardNodeIds: customLogicPatch.guardNodeIds.filter((id) => ids.has(id)),
            sideEffectNodeIds: customLogicPatch.sideEffectNodeIds.filter((id) => ids.has(id)),
          });
          return {
            status: 'applied',
            commandId: `prototype-edge-logic:${transitionId}`,
            message: 'Updated the edge-owned Custom Logic fragment.',
          };
        };
      }
      if (property === 'deleteLogicGraph') {
        return (id: string, description?: string) => {
          if (id !== graphId) return target.deleteLogicGraph(id, description);
          onDetach();
          onClose();
          return {
            status: 'applied',
            commandId: `prototype-edge-logic-detach:${transitionId}`,
            message: 'Detached the edge-owned Custom Logic fragment.',
          };
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }), [commandClient, customLogicPatch, graphId, onClose, onDetach, onUpdate, transitionId]);

  const focusIds = customLogicPatch.guardNodeIds.length + customLogicPatch.sideEffectNodeIds.length > 0
    ? [...new Set([...customLogicPatch.guardNodeIds, ...customLogicPatch.sideEffectNodeIds])]
    : customLogicPatch.nodes.map((node) => node.id);

  return (
    <section class="prototype-edge-logic-overlay" role="dialog" aria-modal="true" aria-label="Custom Logic editor">
      <header class="prototype-edge-logic-header">
        <div>
          <strong>⚡ Custom Logic</strong>
          <small>{scopeKind} scope · edge {transitionId}</small>
        </div>
        <div>
          <span>{customLogicPatch.nodes.length} nodes · {customLogicPatch.connections.length} connections</span>
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </header>
      <div class="prototype-edge-logic-workspace">
        <NodeLogicWorkspace
          project={projectedProject}
          activePageId={activePageId}
          ownerContext={ownerContext}
          mainCommandClient={projectedCommandClient}
          onNotice={onNotice}
          onOpenLivePreview={() => onNotice('Live Preview is available from the Main Canvas.')}
          focusRequest={{ graphId, nodeIds: focusIds, nonce: 1 }}
        />
      </div>
    </section>
  );
}
