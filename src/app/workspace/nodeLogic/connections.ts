import type {
  LogicConnection,
  LogicFrame,
  LogicGraph,
  LogicNode,
} from '../../../core/document/types';
import {
  areLogicPortTypesCompatible,
  createLogicConnection,
  getLogicNodePort,
} from '../../../engines/prototype';
import {
  createLogicId,
  getBakedFramePortWorldPosition,
  getLogicNodePorts,
  getLogicPortWorldPosition,
  touchLogicGraph,
  type LogicPoint,
} from './geometry';

export interface LogicConnectionCheckResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly normalized?: {
    readonly sourceNodeId: string;
    readonly sourcePortId: string;
    readonly targetNodeId: string;
    readonly targetPortId: string;
  };
}

export interface SnapLogicPortMatch {
  readonly nodeId: string;
  readonly portId: string;
  readonly direction: 'in' | 'out';
  readonly position: LogicPoint;
  readonly distance: number;
}

function wouldCreateDataflowCycle(
  graph: LogicGraph,
  sourceNodeId: string,
  targetNodeId: string,
  ignoreConnectionId?: string,
): boolean {
  const depsByNode = new Map<string, string[]>();
  for (const conn of graph.connections) {
    if (ignoreConnectionId && conn.id === ignoreConnectionId) continue;
    const srcNode = graph.nodes.find((n) => n.id === conn.sourceNodeId);
    const tgtNode = graph.nodes.find((n) => n.id === conn.targetNodeId);
    if (!srcNode || !tgtNode) continue;
    const tgtPort = getLogicNodePort(tgtNode.type, conn.targetPortId);
    if (!tgtPort || tgtPort.dataType === 'exec') continue;
    const deps = depsByNode.get(conn.targetNodeId) ?? [];
    deps.push(conn.sourceNodeId);
    depsByNode.set(conn.targetNodeId, deps);
  }

  const visited = new Set<string>();
  const stack = [sourceNodeId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === targetNodeId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const dep of depsByNode.get(current) ?? []) {
      stack.push(dep);
    }
  }
  return false;
}

/**
 * Validates whether two ports can be connected, automatically normalizing
 * input->output drag gestures into canonical output->input connections.
 */
export function canConnectLogicPorts(
  graph: LogicGraph,
  fromNodeId: string,
  fromPortId: string,
  toNodeId: string,
  toPortId: string,
  ignoreConnectionId?: string,
): LogicConnectionCheckResult {
  if (fromNodeId === toNodeId) {
    return { ok: false, reason: 'A node cannot connect to itself.' };
  }

  const fromNode = graph.nodes.find((n) => n.id === fromNodeId);
  const toNode = graph.nodes.find((n) => n.id === toNodeId);
  if (!fromNode || !toNode) {
    return { ok: false, reason: 'One of the logic nodes no longer exists.' };
  }

  const fromPort = getLogicNodePort(fromNode.type, fromPortId);
  const toPort = getLogicNodePort(toNode.type, toPortId);
  if (!fromPort || !toPort) {
    return { ok: false, reason: 'Selected port is not defined on this node.' };
  }

  if (fromPort.direction === toPort.direction) {
    return {
      ok: false,
      reason: fromPort.direction === 'out'
        ? 'Connect an output port to an input port.'
        : 'Connect an input port to an output port.',
    };
  }

  const sourceNode = fromPort.direction === 'out' ? fromNode : toNode;
  const sourcePort = fromPort.direction === 'out' ? fromPort : toPort;
  const targetNode = fromPort.direction === 'out' ? toNode : fromNode;
  const targetPort = fromPort.direction === 'out' ? toPort : fromPort;

  if (!areLogicPortTypesCompatible(sourcePort.dataType, targetPort.dataType)) {
    return {
      ok: false,
      reason: `Cannot connect ${sourcePort.dataType} output to ${targetPort.dataType} input.`,
    };
  }

  const duplicate = graph.connections.some(
    (conn) =>
      conn.id !== ignoreConnectionId
      && conn.sourceNodeId === sourceNode.id
      && conn.sourcePortId === sourcePort.id
      && conn.targetNodeId === targetNode.id
      && conn.targetPortId === targetPort.id,
  );
  if (duplicate) {
    return { ok: false, reason: 'These two ports are already connected.' };
  }

  if (targetPort.dataType !== 'exec' && wouldCreateDataflowCycle(graph, sourceNode.id, targetNode.id, ignoreConnectionId)) {
    return { ok: false, reason: 'Pure data connections cannot form a circular dependency.' };
  }

  return {
    ok: true,
    normalized: {
      sourceNodeId: sourceNode.id,
      sourcePortId: sourcePort.id,
      targetNodeId: targetNode.id,
      targetPortId: targetPort.id,
    },
  };
}

/**
 * Finds the nearest compatible socket within `snapRadius` world units for
 * magnetic drag-and-patch wiring across both visible nodes and Baked Frame Nodes.
 */
export function findSnapLogicPort(
  graph: LogicGraph,
  nodes: readonly LogicNode[],
  anchorNodeId: string,
  anchorPortId: string,
  pointerWorld: LogicPoint,
  snapRadius = 26,
  ignoreConnectionId?: string,
  displayFrames: readonly LogicFrame[] = graph.frames ?? [],
): SnapLogicPortMatch | null {
  let best: SnapLogicPortMatch | null = null;
  const maxDistSq = snapRadius * snapRadius;

  const hiddenInBaked = new Set<string>();
  for (const frame of displayFrames) {
    if (frame.isBaked) {
      for (const cid of frame.childNodeIds) hiddenInBaked.add(cid);
    }
  }

  for (const node of nodes) {
    if (node.id === anchorNodeId || hiddenInBaked.has(node.id)) continue;
    const { inputs, outputs } = getLogicNodePorts(node.type);
    const allPorts = [...inputs, ...outputs];
    for (const port of allPorts) {
      const pos = getLogicPortWorldPosition(node, port.id);
      if (!pos) continue;
      const dx = pos.x - pointerWorld.x;
      const dy = pos.y - pointerWorld.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) continue;
      const check = canConnectLogicPorts(
        graph,
        anchorNodeId,
        anchorPortId,
        node.id,
        port.id,
        ignoreConnectionId,
      );
      if (!check.ok) continue;
      const dist = Math.sqrt(distSq);
      if (!best || dist < best.distance) {
        best = {
          nodeId: node.id,
          portId: port.id,
          direction: port.direction,
          position: pos,
          distance: dist,
        };
      }
    }
  }

  // Also check exposed ports on Baked Frame Nodes
  for (const frame of displayFrames) {
    if (!frame.isBaked || !frame.bakedData) continue;
    frame.bakedData.exposedInputs.forEach((inp, idx) => {
      if (inp.targetNodeId === anchorNodeId) return;
      const pos = getBakedFramePortWorldPosition(frame, 'in', idx);
      const dx = pos.x - pointerWorld.x;
      const dy = pos.y - pointerWorld.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) return;
      const check = canConnectLogicPorts(
        graph,
        anchorNodeId,
        anchorPortId,
        inp.targetNodeId,
        inp.targetPort,
        ignoreConnectionId,
      );
      if (!check.ok) return;
      const dist = Math.sqrt(distSq);
      if (!best || dist < best.distance) {
        best = {
          nodeId: inp.targetNodeId,
          portId: inp.targetPort,
          direction: 'in',
          position: pos,
          distance: dist,
        };
      }
    });
    frame.bakedData.exposedOutputs.forEach((outp, idx) => {
      if (outp.sourceNodeId === anchorNodeId) return;
      const pos = getBakedFramePortWorldPosition(frame, 'out', idx);
      const dx = pos.x - pointerWorld.x;
      const dy = pos.y - pointerWorld.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) return;
      const check = canConnectLogicPorts(
        graph,
        anchorNodeId,
        anchorPortId,
        outp.sourceNodeId,
        outp.sourcePort,
        ignoreConnectionId,
      );
      if (!check.ok) return;
      const dist = Math.sqrt(distSq);
      if (!best || dist < best.distance) {
        best = {
          nodeId: outp.sourceNodeId,
          portId: outp.sourcePort,
          direction: 'out',
          position: pos,
          distance: dist,
        };
      }
    });
  }
  return best;
}

export function addConnectionToGraph(
  graph: LogicGraph,
  fromNodeId: string,
  fromPortId: string,
  toNodeId: string,
  toPortId: string,
): { ok: true; graph: LogicGraph; connection: LogicConnection } | { ok: false; reason: string } {
  const check = canConnectLogicPorts(graph, fromNodeId, fromPortId, toNodeId, toPortId);
  if (!check.ok || !check.normalized) {
    return { ok: false, reason: check.reason ?? 'Invalid port connection.' };
  }

  const { sourceNodeId, sourcePortId, targetNodeId, targetPortId } = check.normalized;
  const targetNode = graph.nodes.find((n) => n.id === targetNodeId);
  const targetPort = targetNode ? getLogicNodePort(targetNode.type, targetPortId) : undefined;

  // Non-exec data inputs receive one upstream source; replace any previous wire cleanly.
  const filteredConnections = targetPort && targetPort.dataType !== 'exec'
    ? graph.connections.filter(
      (conn) => !(conn.targetNodeId === targetNodeId && conn.targetPortId === targetPortId),
    )
    : graph.connections;

  const connection = createLogicConnection({
    id: createLogicId('lconn'),
    sourceNodeId,
    sourcePortId,
    targetNodeId,
    targetPortId,
  });

  return {
    ok: true,
    connection,
    graph: touchLogicGraph({
      ...graph,
      connections: [...filteredConnections, connection],
    }),
  };
}

export function removeConnectionFromGraph(graph: LogicGraph, connectionId: string): LogicGraph {
  const nextConnections = graph.connections.filter((conn) => conn.id !== connectionId);
  if (nextConnections.length === graph.connections.length) return graph;
  return touchLogicGraph({
    ...graph,
    connections: nextConnections,
  });
}

/**
 * Re-patches an existing connection from its original output anchor to a new
 * target input socket in one atomic update. Dropping back onto the exact same
 * target socket returns the original graph untouched.
 */
export function repatchConnectionInGraph(
  graph: LogicGraph,
  connectionId: string,
  newTargetNodeId: string,
  newTargetPortId: string,
): { ok: true; graph: LogicGraph; connection: LogicConnection; unchanged?: boolean } | { ok: false; reason: string } {
  const existing = graph.connections.find((conn) => conn.id === connectionId);
  if (!existing) {
    return { ok: false, reason: 'Connection no longer exists.' };
  }
  if (existing.targetNodeId === newTargetNodeId && existing.targetPortId === newTargetPortId) {
    return { ok: true, graph, connection: existing, unchanged: true };
  }
  const withoutExisting = {
    ...graph,
    connections: graph.connections.filter((conn) => conn.id !== connectionId),
  };
  return addConnectionToGraph(
    withoutExisting,
    existing.sourceNodeId,
    existing.sourcePortId,
    newTargetNodeId,
    newTargetPortId,
  );
}
