import type {
  LogicConnection,
  LogicFrame,
  LogicFrameBounds,
  LogicGraph,
  LogicNetworkSettings,
  LogicNode,
  LogicValueType,
  LogicVariableDefinition,
  LogicVariablePersist,
  LogicVariableScope,
  LogicVariableValue,
} from '../../../core/document/types';
import {
  computeFrameBoundsFromNodes,
  createLogicFrameId,
  createLogicNode,
  createLogicVariable,
  getLogicNodePort,
  isNodeCenterInsideFrame,
  migrateLegacyLogicNode,
  type BuiltInLogicNodeType,
} from '../../../engines/prototype';
import {
  LOGIC_NODE_WIDTH,
  createLogicId,
  touchLogicGraph,
  type LogicPoint,
} from './geometry';

export function computeNextNodePosition(
  graph: LogicGraph,
  viewportCenter: LogicPoint = { x: 260, y: 180 },
): LogicPoint {
  const baseX = Math.round(viewportCenter.x - LOGIC_NODE_WIDTH / 2);
  const baseY = Math.round(viewportCenter.y - 60);
  let x = baseX;
  let y = baseY;
  for (let step = 0; step < 16; step++) {
    const collides = graph.nodes.some(
      (node) => Math.abs(node.x - x) < 36 && Math.abs(node.y - y) < 36,
    );
    if (!collides) break;
    x += 32;
    y += 28;
  }
  return { x, y };
}

export function addNodeToGraph(
  graph: LogicGraph,
  type: BuiltInLogicNodeType,
  position: LogicPoint,
  initialData?: Record<string, string | number | boolean | null>,
): { graph: LogicGraph; node: LogicNode } {
  const node = createLogicNode({
    id: createLogicId('lnode'),
    type,
    x: Math.round(position.x),
    y: Math.round(position.y),
    data: initialData,
  });
  return {
    node,
    graph: touchLogicGraph({
      ...graph,
      nodes: [...graph.nodes, node],
    }),
  };
}

export function moveNodeInGraph(
  graph: LogicGraph,
  nodeId: string,
  x: number,
  y: number,
): LogicGraph {
  const nextX = Math.round(x);
  const nextY = Math.round(y);
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    if (node.x === nextX && node.y === nextY) return node;
    changed = true;
    return { ...node, x: nextX, y: nextY };
  });
  return changed ? touchLogicGraph({ ...graph, nodes }) : graph;
}

export function moveNodesInGraph(
  graph: LogicGraph,
  nodeIds: readonly string[],
  dx: number,
  dy: number,
): LogicGraph {
  const roundedDx = Math.round(dx);
  const roundedDy = Math.round(dy);
  if ((roundedDx === 0 && roundedDy === 0) || nodeIds.length === 0) return graph;
  const idSet = new Set(nodeIds);
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (!idSet.has(node.id)) return node;
    changed = true;
    return {
      ...node,
      x: Math.round(node.x + roundedDx),
      y: Math.round(node.y + roundedDy),
    };
  });
  return changed ? touchLogicGraph({ ...graph, nodes }) : graph;
}

export function updateNodeDataInGraph(
  graph: LogicGraph,
  nodeId: string,
  patch: Record<string, string | number | boolean | null>,
): LogicGraph {
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    changed = true;
    return {
      ...node,
      data: {
        ...node.data,
        ...patch,
      },
    };
  });
  return changed ? touchLogicGraph({ ...graph, nodes }) : graph;
}

export function removeNodesFromGraph(graph: LogicGraph, nodeIds: readonly string[]): LogicGraph {
  if (nodeIds.length === 0) return graph;
  const removeSet = new Set(nodeIds);
  const nextNodes = graph.nodes.filter((node) => !removeSet.has(node.id));
  if (nextNodes.length === graph.nodes.length) return graph;
  const nextConnections = graph.connections.filter(
    (conn) => !removeSet.has(conn.sourceNodeId) && !removeSet.has(conn.targetNodeId),
  );
  const nextFrames = graph.frames
    ? graph.frames.map((frame) => {
        if (!frame.childNodeIds.some((cid) => removeSet.has(cid))) return frame;
        const nextChildIds = frame.childNodeIds.filter((cid) => !removeSet.has(cid));
        const nextExposed = frame.exposedParams?.filter((p) => !removeSet.has(p.nodeId));
        return {
          ...frame,
          childNodeIds: nextChildIds,
          ...(nextExposed ? { exposedParams: nextExposed } : {}),
        };
      })
    : undefined;
  return touchLogicGraph({
    ...graph,
    nodes: nextNodes,
    connections: nextConnections,
    ...(nextFrames ? { frames: nextFrames } : {}),
  });
}

export function removeNodeFromGraph(graph: LogicGraph, nodeId: string): LogicGraph {
  return removeNodesFromGraph(graph, [nodeId]);
}

export function createFrameInGraph(
  graph: LogicGraph,
  options: {
    title?: string;
    color?: string;
    childNodeIds?: readonly string[];
    fallbackOrigin?: LogicPoint;
  } = {},
): { graph: LogicGraph; frame: LogicFrame } {
  const existingFrames = graph.frames ?? [];
  const validNodeIds = new Set(graph.nodes.map((n) => n.id));
  const cleanChildIds = [...new Set((options.childNodeIds ?? []).filter((id) => validNodeIds.has(id)))];
  const childSet = new Set(cleanChildIds);

  // Ensure a node belongs to at most one frame at a time
  const cleanedFrames = existingFrames.map((f) => {
    if (!f.childNodeIds.some((cid) => childSet.has(cid))) return f;
    return {
      ...f,
      childNodeIds: f.childNodeIds.filter((cid) => !childSet.has(cid)),
    };
  });

  const bounds = computeFrameBoundsFromNodes(
    graph.nodes,
    cleanChildIds,
    options.fallbackOrigin ?? { x: 100 + existingFrames.length * 36, y: 90 + existingFrames.length * 28 },
  );
  const title = options.title?.trim() || `Logic Frame ${existingFrames.length + 1}`;
  const frame: LogicFrame = {
    id: createLogicFrameId('lframe'),
    title,
    color: options.color ?? 'teal',
    bounds,
    childNodeIds: cleanChildIds,
    isBaked: false,
    exposedParams: [],
  };
  return {
    frame,
    graph: touchLogicGraph({
      ...graph,
      frames: [...cleanedFrames, frame],
    }),
  };
}

export function updateFrameInGraph(
  graph: LogicGraph,
  frameId: string,
  patch: Partial<Pick<LogicFrame, 'title' | 'color' | 'bounds' | 'childNodeIds' | 'exposedParams'>>,
): LogicGraph {
  const frames = graph.frames ?? [];
  let changed = false;
  const nextFrames = frames.map((frame) => {
    if (frame.id !== frameId) return frame;
    changed = true;
    const nextExposed = patch.exposedParams ?? frame.exposedParams;
    return {
      ...frame,
      ...(patch.title !== undefined ? { title: patch.title.trim() || frame.title } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.bounds !== undefined ? { bounds: { ...patch.bounds } } : {}),
      ...(patch.childNodeIds !== undefined ? { childNodeIds: [...patch.childNodeIds] } : {}),
      ...(nextExposed !== undefined ? { exposedParams: nextExposed.map((p) => ({ ...p })) } : {}),
      ...(frame.bakedData && patch.exposedParams !== undefined
        ? {
            bakedData: {
              ...frame.bakedData,
              exposedParams: patch.exposedParams.map((p) => ({ ...p })),
            },
          }
        : {}),
    };
  });
  return changed ? touchLogicGraph({ ...graph, frames: nextFrames }) : graph;
}

export function moveFrameWithChildrenInGraph(
  graph: LogicGraph,
  frameId: string,
  dx: number,
  dy: number,
): LogicGraph {
  const roundedDx = Math.round(dx);
  const roundedDy = Math.round(dy);
  if (roundedDx === 0 && roundedDy === 0) return graph;
  const frames = graph.frames ?? [];
  const target = frames.find((f) => f.id === frameId);
  if (!target) return graph;

  const childSet = new Set(target.childNodeIds);
  const nextNodes = graph.nodes.map((node) =>
    childSet.has(node.id)
      ? { ...node, x: Math.round(node.x + roundedDx), y: Math.round(node.y + roundedDy) }
      : node,
  );
  const nextFrames = frames.map((frame) =>
    frame.id === frameId
      ? {
          ...frame,
          bounds: {
            ...frame.bounds,
            x: Math.round(frame.bounds.x + roundedDx),
            y: Math.round(frame.bounds.y + roundedDy),
          },
        }
      : frame,
  );
  return touchLogicGraph({
    ...graph,
    nodes: nextNodes,
    frames: nextFrames,
  });
}

function expandBoundsToContain(base: LogicFrameBounds, required: LogicFrameBounds): LogicFrameBounds {
  const minX = Math.min(base.x, required.x);
  const minY = Math.min(base.y, required.y);
  const maxX = Math.max(base.x + base.width, required.x + required.width);
  const maxY = Math.max(base.y + base.height, required.y + required.height);
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  };
}

/**
 * Updates unbaked Smart Logic Frame membership after a user drops a dragged node
 * inside or outside a frame area, expanding the destination frame cleanly if needed.
 */
export function syncNodeFrameMembershipAfterDrag(graph: LogicGraph, nodeId: string): LogicGraph {
  const frames = graph.frames ?? [];
  if (frames.length === 0) return graph;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return graph;

  // Find the topmost unbaked frame whose bounds contain the node center
  let targetFrameId: string | null = null;
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const candidate = frames[i];
    if (candidate.isBaked) continue;
    if (isNodeCenterInsideFrame(node, candidate.bounds)) {
      targetFrameId = candidate.id;
      break;
    }
  }

  let changed = false;
  const nextFrames = frames.map((frame) => {
    if (frame.isBaked) return frame;
    const isMember = frame.childNodeIds.includes(nodeId);
    if (frame.id === targetFrameId) {
      if (!isMember) {
        changed = true;
        const nextChildIds = [...frame.childNodeIds, nodeId];
        const expandedBounds = expandBoundsToContain(
          frame.bounds,
          computeFrameBoundsFromNodes(graph.nodes, nextChildIds, { x: frame.bounds.x, y: frame.bounds.y }),
        );
        return { ...frame, childNodeIds: nextChildIds, bounds: expandedBounds };
      }
      // Already a member; expand frame bounds slightly if node moved near edge
      const padded = expandBoundsToContain(
        frame.bounds,
        computeFrameBoundsFromNodes(graph.nodes, frame.childNodeIds, { x: frame.bounds.x, y: frame.bounds.y }),
      );
      if (
        padded.x !== frame.bounds.x ||
        padded.y !== frame.bounds.y ||
        padded.width !== frame.bounds.width ||
        padded.height !== frame.bounds.height
      ) {
        changed = true;
        return { ...frame, bounds: padded };
      }
      return frame;
    }
    if (isMember) {
      changed = true;
      return {
        ...frame,
        childNodeIds: frame.childNodeIds.filter((cid) => cid !== nodeId),
        ...(frame.exposedParams
          ? { exposedParams: frame.exposedParams.filter((p) => p.nodeId !== nodeId) }
          : {}),
      };
    }
    return frame;
  });

  return changed ? touchLogicGraph({ ...graph, frames: nextFrames }) : graph;
}

export function removeFrameFromGraph(
  graph: LogicGraph,
  frameId: string,
  deleteChildren = false,
): LogicGraph {
  const frames = graph.frames ?? [];
  const target = frames.find((f) => f.id === frameId);
  if (!target) return graph;

  const nextFrames = frames.filter((f) => f.id !== frameId);
  if (!deleteChildren) {
    return touchLogicGraph({
      ...graph,
      frames: nextFrames,
    });
  }
  const removeSet = new Set(target.childNodeIds);
  const nextNodes = graph.nodes.filter((n) => !removeSet.has(n.id));
  const nextConnections = graph.connections.filter(
    (c) => !removeSet.has(c.sourceNodeId) && !removeSet.has(c.targetNodeId),
  );
  return touchLogicGraph({
    ...graph,
    nodes: nextNodes,
    connections: nextConnections,
    frames: nextFrames,
  });
}

export function getDefaultInitialValueForType(valueType: LogicValueType): LogicVariableValue {
  if (valueType === 'number') return 0;
  if (valueType === 'boolean') return false;
  if (valueType === 'list') return '[]';
  if (valueType === 'object') return '{}';
  return '';
}

export function addVariableToGraph(
  graph: LogicGraph,
  args: {
    name: string;
    valueType: LogicValueType;
    initialValue: LogicVariableValue;
    scope?: LogicVariableScope;
    persist?: LogicVariablePersist;
    computed?: boolean;
    computedExpression?: string;
  },
): { graph: LogicGraph; variable: LogicVariableDefinition } {
  const trimmedName = args.name.trim() || `var${(graph.variables?.length ?? 0) + 1}`;
  const variable = createLogicVariable({
    id: createLogicId('lvar'),
    name: trimmedName,
    valueType: args.valueType,
    initialValue: args.initialValue,
    scope: args.scope ?? 'local',
    persist: args.persist ?? 'none',
    ...(args.computed ? { computed: true, computedExpression: args.computedExpression ?? '' } : {}),
  });
  return {
    variable,
    graph: touchLogicGraph({
      ...graph,
      variables: [...(graph.variables ?? []), variable],
    }),
  };
}

export function updateVariableInGraph(
  graph: LogicGraph,
  variableId: string,
  patch: Partial<
    Pick<
      LogicVariableDefinition,
      'name' | 'valueType' | 'initialValue' | 'scope' | 'persist' | 'computed' | 'computedExpression'
    >
  >,
): LogicGraph {
  const currentVars = graph.variables ?? [];
  let changed = false;
  const nextVars = currentVars.map((variable) => {
    if (variable.id !== variableId) return variable;
    changed = true;
    const nextType = patch.valueType ?? variable.valueType;
    let nextInitial = patch.initialValue !== undefined ? patch.initialValue : variable.initialValue;
    if (patch.valueType && patch.valueType !== variable.valueType && patch.initialValue === undefined) {
      nextInitial = getDefaultInitialValueForType(nextType);
    }
    return {
      ...variable,
      ...(patch.name !== undefined ? { name: patch.name.trim() || variable.name } : {}),
      valueType: nextType,
      initialValue: nextInitial,
      ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
      ...(patch.persist !== undefined ? { persist: patch.persist } : {}),
      ...(patch.computed !== undefined ? { computed: patch.computed } : {}),
      ...(patch.computedExpression !== undefined ? { computedExpression: patch.computedExpression } : {}),
    };
  });
  return changed ? touchLogicGraph({ ...graph, variables: nextVars }) : graph;
}

export function removeVariableFromGraph(graph: LogicGraph, variableId: string): LogicGraph {
  const currentVars = graph.variables ?? [];
  const nextVars = currentVars.filter((variable) => variable.id !== variableId);
  if (nextVars.length === currentVars.length) return graph;
  return touchLogicGraph({
    ...graph,
    variables: nextVars,
  });
}

export function updateNetworkSettingsInGraph(
  graph: LogicGraph,
  patch: Partial<LogicNetworkSettings>,
): LogicGraph {
  const current: LogicNetworkSettings = graph.networkSettings ?? {
    baseUrl: '',
    globalHeaders: '',
    authSecretRef: '',
  };
  return touchLogicGraph({
    ...graph,
    networkSettings: {
      baseUrl: patch.baseUrl ?? current.baseUrl,
      globalHeaders: patch.globalHeaders ?? current.globalHeaders,
      authSecretRef: patch.authSecretRef ?? current.authSecretRef,
    },
  });
}

/**
 * Losslessly upgrades a single deprecated legacy v1 node inside a LogicGraph to
 * its modern primary node equivalent while remapping connected wire ports and
 * preserving node position, ID, and frame membership.
 */
export function migrateLegacyNodeInGraph(graph: LogicGraph, nodeId: string): LogicGraph {
  const targetNode = graph.nodes.find((node) => node.id === nodeId);
  if (!targetNode) return graph;
  const migration = migrateLegacyLogicNode(targetNode);
  if (!migration.migrated) return graph;

  const nextNodes = graph.nodes.map((node) => (node.id === nodeId ? migration.node : node));
  const nextConnections: LogicConnection[] = [];
  for (const conn of graph.connections) {
    let nextConn = conn;
    if (conn.sourceNodeId === nodeId && migration.outputPortMap[conn.sourcePortId]) {
      nextConn = {
        ...nextConn,
        sourcePortId: migration.outputPortMap[conn.sourcePortId],
      };
    }
    if (conn.targetNodeId === nodeId && migration.inputPortMap[conn.targetPortId]) {
      nextConn = {
        ...nextConn,
        targetPortId: migration.inputPortMap[conn.targetPortId],
      };
    }
    // Keep only connections whose endpoints still exist on the upgraded node
    const sourceNode = nextNodes.find((n) => n.id === nextConn.sourceNodeId);
    const targetNodeAfter = nextNodes.find((n) => n.id === nextConn.targetNodeId);
    const sourcePortDef = sourceNode ? getLogicNodePort(sourceNode.type, nextConn.sourcePortId) : undefined;
    const targetPortDef = targetNodeAfter ? getLogicNodePort(targetNodeAfter.type, nextConn.targetPortId) : undefined;
    const sourceOk =
      nextConn.sourceNodeId !== nodeId ||
      Boolean(sourcePortDef && sourcePortDef.direction === 'out');
    const targetOk =
      nextConn.targetNodeId !== nodeId ||
      Boolean(targetPortDef && targetPortDef.direction === 'in');
    if (sourceOk && targetOk) {
      nextConnections.push(nextConn);
    }
  }

  return touchLogicGraph({
    ...graph,
    nodes: nextNodes,
    connections: nextConnections,
  });
}
