import { useMemo } from 'preact/hooks';
import type { FolioProject, LogicGraph, PrototypeCustomLogicPatch, PrototypeScopeKind } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { NativeCommandResult } from '../../core/commands/types';
import type { NodeLogicOwnerContext } from './nodeLogic/ownership';
import NodeLogicWorkspace from './NodeLogicWorkspace';
import './PrototypeCanvasWorkspace.css';

interface PrototypeEdgeNodeLogicProjectionProps {
  project: FolioProject;
  activePageId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  transitionId: string;
  projectionSession: number;
  customLogicPatch: PrototypeCustomLogicPatch;
  commandClient: MainCanvasCommandClient;
  onUpdate: (patch: PrototypeCustomLogicPatch) => NativeCommandResult;
  onDetach: () => NativeCommandResult;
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
  projectionSession,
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
          return onUpdate({
            ...customLogicPatch,
            preservedRawGraph: true,
            nodes: nextGraph.nodes,
            connections: nextGraph.connections,
            guardNodeIds: customLogicPatch.guardNodeIds.filter((id) => ids.has(id)),
            sideEffectNodeIds: customLogicPatch.sideEffectNodeIds.filter((id) => ids.has(id)),
          });
        };
      }
      if (property === 'deleteLogicGraph') {
        return (id: string, description?: string) => {
          if (id !== graphId) return target.deleteLogicGraph(id, description);
          const result = onDetach();
          if (result.status === 'applied') onClose();
          return result;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }), [commandClient, customLogicPatch, graphId, onClose, onDetach, onUpdate, transitionId]);

  const lastLogicNode = customLogicPatch.nodes[customLogicPatch.nodes.length - 1];
  const focusIds = customLogicPatch.guardNodeIds.length + customLogicPatch.sideEffectNodeIds.length > 0
    ? [...new Set([
      ...customLogicPatch.guardNodeIds,
      ...customLogicPatch.sideEffectNodeIds,
      ...(lastLogicNode ? [lastLogicNode.id] : []),
    ])]
    : customLogicPatch.nodes.map((node) => node.id);

  return (
    <section
      class="prototype-edge-logic-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Custom Logic editor"
      data-testid="prototype-edge-logic-projection"
      data-projection-node-count={customLogicPatch.nodes.length}
      data-projection-node-ids={customLogicPatch.nodes.map((node) => node.id).join(',')}
      data-projection-session={projectionSession}
    >
      <header class="prototype-edge-logic-header">
        <div>
          <strong>⚡ Custom Logic</strong>
          <small>{scopeKind} scope · edge {transitionId}</small>
        </div>
        <div>
          <span>{customLogicPatch.nodes.length} nodes · {customLogicPatch.connections.length} connections</span>
          <button type="button" data-testid="prototype-edge-logic-close" onClick={onClose}>Close</button>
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
          focusRequest={{ graphId, nodeIds: focusIds, nonce: projectionSession }}
        />
      </div>
    </section>
  );
}
