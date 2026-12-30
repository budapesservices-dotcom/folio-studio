import type {
  LogicFrame,
  LogicGraph,
  LogicNode,
} from '../../../core/document/types';
import {
  BAKED_FRAME_NODE_WIDTH,
  LOGIC_NODE_CATALOG,
  PRIMARY_LOGIC_NODE_TYPES,
  getLogicNodeDefinition,
  getLogicNodePort,
  type LogicNodeCategory,
  type LogicPortDataType,
  type LogicPortDefinition,
} from '../../../engines/prototype';

export const LOGIC_NODE_WIDTH = 236;
export const LOGIC_NODE_HEADER_HEIGHT = 38;
export const LOGIC_NODE_SUBTITLE_HEIGHT = 22;
export const LOGIC_SOURCE_PICKER_HEIGHT = 34;
export const LOGIC_PORT_ROW_HEIGHT = 26;
export const LOGIC_NODE_BODY_PAD_Y = 8;

export type SourceLogicNodeType =
  | 'source.element'
  | 'source.context'
  | 'source.external'
  | 'source.page'
  | 'source.component'
  | 'source.theme';

export function isSourceLogicNodeType(type: string): type is SourceLogicNodeType {
  return (
    type === 'source.element'
    || type === 'source.context'
    || type === 'source.external'
    || type === 'source.page'
    || type === 'source.component'
    || type === 'source.theme'
  );
}

/**
 * Returns the set of entity IDs (pageId, componentId, targetNodeId, or themeId)
 * already bound to other source nodes of the same type in the graph so UI
 * dropdowns can grey out and disable already-used entries.
 */
export function getUsedSourceReferenceIds(
  graph: LogicGraph | null | undefined,
  nodeType: SourceLogicNodeType,
  excludeNodeId?: string,
): Set<string> {
  const used = new Set<string>();
  if (!graph) return used;
  const key =
    nodeType === 'source.page'
      ? 'pageId'
      : nodeType === 'source.component'
        ? 'componentId'
        : nodeType === 'source.element'
          ? 'targetNodeId'
          : nodeType === 'source.theme'
            ? 'themeId'
            : nodeType === 'source.context'
              ? 'pageId'
              : 'endpoint';
  for (const node of graph.nodes) {
    if (node.type !== nodeType) continue;
    if (excludeNodeId && node.id === excludeNodeId) continue;
    const raw = node.data[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      used.add(raw.trim());
    }
  }
  return used;
}

export interface LogicPoint {
  readonly x: number;
  readonly y: number;
}

export interface LogicViewportTransform {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
}

export interface LogicMarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

let fallbackLogicIdSeq = 1;

export function createLogicId(prefix: string): string {
  const randomId = globalThis.crypto?.randomUUID?.();
  if (randomId) return `${prefix}-${randomId.slice(0, 10)}`;
  return `${prefix}-${Date.now().toString(36)}-${fallbackLogicIdSeq++}`;
}

export function touchLogicGraph(graph: LogicGraph, now = new Date().toISOString()): LogicGraph {
  return { ...graph, updatedAt: now };
}

export function getLogicNodePorts(type: string): {
  readonly inputs: readonly LogicPortDefinition[];
  readonly outputs: readonly LogicPortDefinition[];
} {
  const def = getLogicNodeDefinition(type);
  if (!def) return { inputs: [], outputs: [] };
  return {
    inputs: def.ports.filter((port) => port.direction === 'in'),
    outputs: def.ports.filter((port) => port.direction === 'out'),
  };
}

export function getLogicNodeCategory(type: string): LogicNodeCategory | 'custom' {
  return getLogicNodeDefinition(type)?.category ?? 'custom';
}

export function getLogicNodeSubheaderHeight(type: string): number {
  return isSourceLogicNodeType(type) ? LOGIC_SOURCE_PICKER_HEIGHT : LOGIC_NODE_SUBTITLE_HEIGHT;
}

export function getLogicNodeHeight(node: Pick<LogicNode, 'type'>): number {
  const { inputs, outputs } = getLogicNodePorts(node.type);
  const rows = Math.max(1, inputs.length, outputs.length);
  return LOGIC_NODE_HEADER_HEIGHT + getLogicNodeSubheaderHeight(node.type) + LOGIC_NODE_BODY_PAD_Y * 2 + rows * LOGIC_PORT_ROW_HEIGHT;
}

export function getLogicPortLocalPosition(
  node: Pick<LogicNode, 'type'>,
  portId: string,
): LogicPoint | null {
  const { inputs, outputs } = getLogicNodePorts(node.type);
  const subheaderH = getLogicNodeSubheaderHeight(node.type);
  const inIdx = inputs.findIndex((port) => port.id === portId);
  if (inIdx >= 0) {
    return {
      x: 0,
      y:
        LOGIC_NODE_HEADER_HEIGHT
        + subheaderH
        + LOGIC_NODE_BODY_PAD_Y
        + inIdx * LOGIC_PORT_ROW_HEIGHT
        + LOGIC_PORT_ROW_HEIGHT / 2,
    };
  }
  const outIdx = outputs.findIndex((port) => port.id === portId);
  if (outIdx >= 0) {
    return {
      x: LOGIC_NODE_WIDTH,
      y:
        LOGIC_NODE_HEADER_HEIGHT
        + subheaderH
        + LOGIC_NODE_BODY_PAD_Y
        + outIdx * LOGIC_PORT_ROW_HEIGHT
        + LOGIC_PORT_ROW_HEIGHT / 2,
    };
  }
  return null;
}

export function getLogicPortWorldPosition(
  node: Pick<LogicNode, 'type' | 'x' | 'y'>,
  portId: string,
): LogicPoint | null {
  const local = getLogicPortLocalPosition(node, portId);
  if (!local) return null;
  return { x: node.x + local.x, y: node.y + local.y };
}

/**
 * Generates a smooth horizontal cubic Bezier SVG path connecting an output
 * port on the right of a node to an input port on the left of a target node.
 */
export function buildLogicWirePath(start: LogicPoint, end: LogicPoint): string {
  const dx = end.x - start.x;
  const dy = Math.abs(end.y - start.y);
  const handleOffset = dx >= 0
    ? Math.max(48, Math.min(180, dx * 0.5))
    : Math.max(72, Math.min(200, Math.abs(dx) * 0.45 + dy * 0.25));
  const c1x = start.x + handleOffset;
  const c1y = start.y;
  const c2x = end.x - handleOffset;
  const c2y = end.y;
  return `M ${Math.round(start.x * 10) / 10} ${Math.round(start.y * 10) / 10} C ${Math.round(c1x * 10) / 10} ${Math.round(c1y * 10) / 10}, ${Math.round(c2x * 10) / 10} ${Math.round(c2y * 10) / 10}, ${Math.round(end.x * 10) / 10} ${Math.round(end.y * 10) / 10}`;
}

export function getLogicWireMidpoint(start: LogicPoint, end: LogicPoint): LogicPoint {
  return {
    x: (start.x + end.x) / 2,
    y: (start.y + end.y) / 2,
  };
}

export function getLogicPortDataType(nodeType: string, portId: string): LogicPortDataType {
  return getLogicNodePort(nodeType, portId)?.dataType ?? 'any';
}

export function getBakedFrameNodeHeight(frame: LogicFrame): number {
  const inputsCount = frame.bakedData?.exposedInputs.length ?? 0;
  const outputsCount = frame.bakedData?.exposedOutputs.length ?? 0;
  const rowCount = Math.max(1, inputsCount, outputsCount);
  return LOGIC_NODE_HEADER_HEIGHT + LOGIC_NODE_SUBTITLE_HEIGHT + LOGIC_NODE_BODY_PAD_Y * 2 + rowCount * LOGIC_PORT_ROW_HEIGHT;
}

export function getBakedFramePortWorldPosition(
  frame: LogicFrame,
  direction: 'in' | 'out',
  rowIndex: number,
): LogicPoint {
  const x = direction === 'in' ? frame.bounds.x : frame.bounds.x + BAKED_FRAME_NODE_WIDTH;
  const y =
    frame.bounds.y
    + LOGIC_NODE_HEADER_HEIGHT
    + LOGIC_NODE_SUBTITLE_HEIGHT
    + LOGIC_NODE_BODY_PAD_Y
    + rowIndex * LOGIC_PORT_ROW_HEIGHT
    + LOGIC_PORT_ROW_HEIGHT / 2;
  return { x, y };
}

/**
 * Resolves the visual world position of `(nodeId, portId)`. If `nodeId` is
 * collapsed inside a Baked Smart Logic Frame, routes the endpoint seamlessly
 * to the corresponding exposed port socket on the Baked Frame Node card.
 */
export function resolveLogicPortWorldPosition(
  displayNodesById: ReadonlyMap<string, LogicNode>,
  displayFrames: readonly LogicFrame[],
  nodeId: string,
  portId: string,
  direction: 'in' | 'out',
): LogicPoint | null {
  for (const frame of displayFrames) {
    if (!frame.isBaked || !frame.bakedData) continue;
    if (!frame.childNodeIds.includes(nodeId)) continue;
    if (direction === 'in') {
      const idx = frame.bakedData.exposedInputs.findIndex(
        (inp) => inp.targetNodeId === nodeId && inp.targetPort === portId,
      );
      if (idx >= 0) {
        return getBakedFramePortWorldPosition(frame, 'in', idx);
      }
      return getBakedFramePortWorldPosition(frame, 'in', 0);
    }
    const idx = frame.bakedData.exposedOutputs.findIndex(
      (outp) => outp.sourceNodeId === nodeId && outp.sourcePort === portId,
    );
    if (idx >= 0) {
      return getBakedFramePortWorldPosition(frame, 'out', idx);
    }
    return getBakedFramePortWorldPosition(frame, 'out', 0);
  }
  const node = displayNodesById.get(nodeId);
  return node ? getLogicPortWorldPosition(node, portId) : null;
}

export function normalizeLogicMarqueeRect(start: LogicPoint, end: LogicPoint): LogicMarqueeRect {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function getLogicNodeIdsInMarquee(
  nodes: readonly LogicNode[],
  rect: LogicMarqueeRect,
  hiddenNodeIds?: ReadonlySet<string>,
): string[] {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const matched: string[] = [];
  for (const node of nodes) {
    if (hiddenNodeIds?.has(node.id)) continue;
    const nodeRight = node.x + LOGIC_NODE_WIDTH;
    const nodeBottom = node.y + getLogicNodeHeight(node);
    const intersects =
      node.x <= right
      && nodeRight >= rect.x
      && node.y <= bottom
      && nodeBottom >= rect.y;
    if (intersects) {
      matched.push(node.id);
    }
  }
  return matched;
}

export function computeFitViewTransform(
  nodes: readonly LogicNode[],
  viewportWidth: number,
  viewportHeight: number,
): LogicViewportTransform {
  if (nodes.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { panX: 48, panY: 48, zoom: 0.6 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const h = getLogicNodeHeight(node);
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + LOGIC_NODE_WIDTH);
    maxY = Math.max(maxY, node.y + h);
  }
  const padding = Math.min(48, Math.max(20, Math.round(Math.min(viewportWidth, viewportHeight) * 0.08)));
  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(100, maxY - minY);
  const rawZoom = Math.min(
    (viewportWidth - padding * 2) / contentW,
    (viewportHeight - padding * 2) / contentH,
  );
  const zoom = Math.max(0.15, Math.min(0.6, Math.round(rawZoom * 100) / 100));
  const panX = Math.round((viewportWidth - contentW * zoom) / 2 - minX * zoom);
  const panY = Math.round((viewportHeight - contentH * zoom) / 2 - minY * zoom);
  return { panX, panY, zoom };
}

export const LOGIC_CATALOG_LIST = Object.freeze(
  PRIMARY_LOGIC_NODE_TYPES.map((type) => LOGIC_NODE_CATALOG[type]),
);
