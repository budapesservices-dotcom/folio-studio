/**
 * Pan/zoom node-wire world layer for NodeLogicWorkspace:
 * unbaked Smart Logic Frames, SVG connection wires, baked Frame function blocks,
 * HTML Logic Node cards, empty graph hint, and marquee selection box.
 */

import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioPage,
  LogicFrame,
  LogicGraph,
  LogicNode,
  LogicVariableDefinition,
} from '../../core/document/types';
import {
  BAKED_FRAME_NODE_WIDTH,
  getLogicFrameColorPreset,
  getLogicNodeDefinition,
} from '../../engines/prototype';
import {
  LOGIC_NODE_WIDTH,
  buildLogicWirePath,
  canConnectLogicPorts,
  getLogicNodeCategory,
  getLogicNodePorts,
  getLogicNodeSummary,
  getLogicPortDataType,
  isSourceLogicNodeType,
  resolveLogicPortWorldPosition,
  type LogicViewportTransform,
} from './nodeLogicGraphHelpers';
import { NodeLogicInlineSourcePicker } from './NodeLogicInlineSourcePicker';
import type { NodeLogicInspectorTab } from './NodeLogicInspector';
import {
  CATEGORY_MARKERS,
  type FrameDragState,
  type NodeDragState,
  type WireLiftCandidate,
  type WirePatchState,
} from './nodeLogicWorkspaceTypes';

export interface NodeLogicCanvasWorldProps {
  readonly activeGraph: LogicGraph;
  readonly viewport: LogicViewportTransform;
  readonly displayFrames: readonly LogicFrame[];
  readonly displayNodes: readonly LogicNode[];
  readonly displayNodesById: ReadonlyMap<string, LogicNode>;
  readonly bakedFrameByChildId: ReadonlyMap<string, LogicFrame>;
  readonly selectedFrameId: string | null;
  readonly selectedNodeId: string | null;
  readonly selectedNodeIds: readonly string[];
  readonly selectedConnectionId: string | null;
  readonly openGuideNodeId: string | null;
  readonly connectedPortKeys: ReadonlySet<string>;
  readonly wirePatch: WirePatchState | null;
  readonly isWireActivelyShown: boolean;
  readonly isUnpluggingWire: boolean;
  readonly pendingWirePath: string | null;
  readonly marqueeRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly diagnosticsByNodeId: ReadonlyMap<string, { readonly errors: number; readonly warnings: number }>;
  readonly scopedAstNodes: readonly DesignNode[];
  readonly availableVariables: readonly LogicVariableDefinition[];
  readonly themes: DesignTokenCollection['themes'];
  readonly animations: readonly AnimationClip[];
  readonly pages: readonly FolioPage[];
  readonly components: readonly ComponentDefinition[];
  readonly onCommitGraphUpdate: (nextGraph: LogicGraph, description: string) => void;
  readonly onSelectFrameId: (frameId: string | null) => void;
  readonly onSelectNodeId: (nodeId: string | null) => void;
  readonly onSelectNodeIds: (updater: string[] | ((prev: string[]) => string[])) => void;
  readonly onSelectConnectionId: (connectionId: string | null) => void;
  readonly onSetInspectorTab: (tab: NodeLogicInspectorTab) => void;
  readonly onSetOpenGuideNodeId: (updater: string | null | ((current: string | null) => string | null)) => void;
  readonly onSetFrameDrag: (drag: FrameDragState) => void;
  readonly onSetNodeDrag: (drag: NodeDragState) => void;
  readonly onSetWireLiftCandidate: (candidate: WireLiftCandidate) => void;
  readonly onBakeFrame: (frameId: string) => void;
  readonly onUnbakeFrame: (frameId: string) => void;
  readonly onPortPointerDown: (
    event: PointerEvent,
    nodeId: string,
    portId: string,
    direction: 'in' | 'out',
  ) => void;
  readonly onPortClick: (
    event: MouseEvent,
    nodeId: string,
    portId: string,
    direction: 'in' | 'out',
  ) => void;
}

export function NodeLogicCanvasWorld({
  activeGraph,
  viewport,
  displayFrames,
  displayNodes,
  displayNodesById,
  bakedFrameByChildId,
  selectedFrameId,
  selectedNodeId,
  selectedNodeIds,
  selectedConnectionId,
  openGuideNodeId,
  connectedPortKeys,
  wirePatch,
  isWireActivelyShown,
  isUnpluggingWire,
  pendingWirePath,
  marqueeRect,
  diagnosticsByNodeId,
  scopedAstNodes,
  availableVariables,
  themes,
  animations,
  pages,
  components,
  onCommitGraphUpdate,
  onSelectFrameId,
  onSelectNodeId,
  onSelectNodeIds,
  onSelectConnectionId,
  onSetInspectorTab,
  onSetOpenGuideNodeId,
  onSetFrameDrag,
  onSetNodeDrag,
  onSetWireLiftCandidate,
  onBakeFrame,
  onUnbakeFrame,
  onPortPointerDown,
  onPortClick,
}: NodeLogicCanvasWorldProps) {
  return (
    <div
      class="nl-canvas-world"
      style={{
        transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.zoom})`,
      }}
    >
      {/* Unbaked Smart Logic Frames (Background Containers) */}
      {displayFrames
        .filter((frame) => !frame.isBaked)
        .map((frame) => {
          const colorPreset = getLogicFrameColorPreset(frame.color);
          const isFrameSelected = selectedFrameId === frame.id;
          return (
            <section
              key={frame.id}
              data-logic-frame-id={frame.id}
              data-testid={`nl-frame-${frame.id}`}
              aria-label={`Smart Logic Frame ${frame.title}`}
              class={`nl-frame-box ${isFrameSelected ? 'is-selected' : ''}`}
              style={{
                width: `${frame.bounds.width}px`,
                height: `${frame.bounds.height}px`,
                transform: `translate(${frame.bounds.x}px, ${frame.bounds.y}px)`,
                backgroundColor: colorPreset.bg,
                borderColor: isFrameSelected ? colorPreset.accent : colorPreset.border,
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onSelectFrameId(frame.id);
                onSelectNodeId(null);
                onSelectNodeIds([]);
                onSelectConnectionId(null);
                onSetInspectorTab('node');
              }}
            >
              <header
                class="nl-frame-header"
                style={{ borderBottomColor: colorPreset.border }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  onSelectFrameId(frame.id);
                  onSelectNodeId(null);
                  onSelectNodeIds([]);
                  onSelectConnectionId(null);
                  onSetInspectorTab('node');
                  onSetFrameDrag({
                    frameId: frame.id,
                    pointerId: event.pointerId,
                    startClientX: event.clientX,
                    startClientY: event.clientY,
                    dx: 0,
                    dy: 0,
                  });
                }}
              >
                <span
                  class="nl-frame-accent-dot"
                  style={{ backgroundColor: colorPreset.accent }}
                  aria-hidden="true"
                />
                <strong class="nl-frame-title">{frame.title}</strong>
                <span class="nl-frame-count nl-tabular">
                  {frame.childNodeIds.length} node{frame.childNodeIds.length === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  class="nl-frame-mini-btn is-bake"
                  data-testid={`nl-frame-bake-${frame.id}`}
                  aria-label={`Bake frame ${frame.title}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onBakeFrame(frame.id);
                  }}
                >
                  Bake
                </button>
              </header>
            </section>
          );
        })}

      {/* SVG Wire Layer */}
      <svg class="nl-wires-svg" aria-label="Logic connections">
        {activeGraph.connections.map((conn) => {
          const srcFrame = bakedFrameByChildId.get(conn.sourceNodeId);
          const tgtFrame = bakedFrameByChildId.get(conn.targetNodeId);
          // Hide frozen internal wires inside the same Baked Frame
          if (srcFrame && tgtFrame && srcFrame.id === tgtFrame.id) {
            return null;
          }
          const srcNode = displayNodesById.get(conn.sourceNodeId);
          const tgtNode = displayNodesById.get(conn.targetNodeId);
          if (!srcNode || !tgtNode) return null;
          const start = resolveLogicPortWorldPosition(
            displayNodesById,
            displayFrames,
            conn.sourceNodeId,
            conn.sourcePortId,
            'out',
          );
          const end = resolveLogicPortWorldPosition(
            displayNodesById,
            displayFrames,
            conn.targetNodeId,
            conn.targetPortId,
            'in',
          );
          if (!start || !end) return null;
          const pathD = buildLogicWirePath(start, end);
          const dataType = getLogicPortDataType(srcNode.type, conn.sourcePortId);
          const isSelected = selectedConnectionId === conn.id;
          const isDetachedDragging = Boolean(
            isWireActivelyShown && wirePatch?.detachedConnection?.id === conn.id,
          );
          return (
            <g
              key={conn.id}
              data-connection-id={conn.id}
              class={`nl-wire-group nl-wire-${dataType} ${isSelected ? 'is-selected' : ''} ${isDetachedDragging ? 'is-dragging-detached' : ''}`}
            >
              <path
                d={pathD}
                class="nl-wire-hit"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  onSetWireLiftCandidate({
                    connection: conn,
                    pointerId: event.pointerId,
                    startClientX: event.clientX,
                    startClientY: event.clientY,
                  });
                }}
              />
              <path d={pathD} class="nl-wire-stroke" />
            </g>
          );
        })}
        {pendingWirePath && (
          <path
            d={pendingWirePath}
            class={`nl-wire-pending ${isUnpluggingWire ? 'is-unplugging' : ''} ${wirePatch?.snapTarget ? 'is-snapped' : ''}`}
          />
        )}
      </svg>

      {/* Baked Smart Logic Frame Nodes (Collapsed Function Blocks) */}
      {displayFrames
        .filter((frame) => frame.isBaked && frame.bakedData)
        .map((frame) => {
          const baked = frame.bakedData!;
          const colorPreset = getLogicFrameColorPreset(frame.color);
          const isFrameSelected = selectedFrameId === frame.id;
          const rowCount = Math.max(1, baked.exposedInputs.length, baked.exposedOutputs.length);
          return (
            <article
              key={frame.id}
              data-logic-frame-id={frame.id}
              data-testid={`nl-baked-frame-${frame.id}`}
              class={`nl-node-card nl-baked-frame-card ${isFrameSelected ? 'is-selected' : ''}`}
              style={{
                width: `${BAKED_FRAME_NODE_WIDTH}px`,
                transform: `translate(${frame.bounds.x}px, ${frame.bounds.y}px)`,
                borderColor: isFrameSelected ? colorPreset.accent : colorPreset.border,
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onSelectFrameId(frame.id);
                onSelectNodeId(null);
                onSelectNodeIds([]);
                onSelectConnectionId(null);
                onSetInspectorTab('node');
              }}
            >
              <header
                class="nl-node-header nl-baked-frame-header"
                style={{ borderBottomColor: colorPreset.border }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  onSelectFrameId(frame.id);
                  onSelectNodeId(null);
                  onSelectNodeIds([]);
                  onSelectConnectionId(null);
                  onSetInspectorTab('node');
                  onSetFrameDrag({
                    frameId: frame.id,
                    pointerId: event.pointerId,
                    startClientX: event.clientX,
                    startClientY: event.clientY,
                    dx: 0,
                    dy: 0,
                  });
                }}
              >
                <span
                  class="nl-baked-fn-glyph"
                  style={{ color: colorPreset.accent }}
                  aria-hidden="true"
                >
                  ƒ
                </span>
                <strong class="nl-node-title">{frame.title}</strong>
                <button
                  type="button"
                  class="nl-frame-mini-btn"
                  data-testid={`nl-frame-unbake-${frame.id}`}
                  aria-label={`Unbake frame ${frame.title}`}
                  title="Unbake to edit internal nodes"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onUnbakeFrame(frame.id);
                  }}
                >
                  Unbake
                </button>
              </header>
              <div class="nl-node-subtitle nl-tabular">
                Baked · {frame.childNodeIds.length} node{frame.childNodeIds.length === 1 ? '' : 's'} · {baked.exposedParams.length} param{baked.exposedParams.length === 1 ? '' : 's'}
              </div>
              <div class="nl-node-ports">
                {Array.from({ length: rowCount }).map((_, rowIdx) => {
                  const expIn = baked.exposedInputs[rowIdx];
                  const expOut = baked.exposedOutputs[rowIdx];
                  const inDataType = expIn?.dataType ?? (expIn?.kind === 'exec' ? 'exec' : 'any');
                  const outDataType = expOut?.dataType ?? (expOut?.kind === 'exec' ? 'exec' : 'any');

                  const inConnected = Boolean(
                    expIn && connectedPortKeys.has(`${expIn.targetNodeId}:${expIn.targetPort}`),
                  );
                  const outConnected = Boolean(
                    expOut && connectedPortKeys.has(`${expOut.sourceNodeId}:${expOut.sourcePort}`),
                  );
                  const inCompatible = Boolean(
                    isWireActivelyShown &&
                      wirePatch &&
                      expIn &&
                      canConnectLogicPorts(
                        activeGraph,
                        wirePatch.anchorNodeId,
                        wirePatch.anchorPortId,
                        expIn.targetNodeId,
                        expIn.targetPort,
                        wirePatch.detachedConnection?.id,
                      ).ok,
                  );
                  const outCompatible = Boolean(
                    isWireActivelyShown &&
                      wirePatch &&
                      expOut &&
                      canConnectLogicPorts(
                        activeGraph,
                        wirePatch.anchorNodeId,
                        wirePatch.anchorPortId,
                        expOut.sourceNodeId,
                        expOut.sourcePort,
                        wirePatch.detachedConnection?.id,
                      ).ok,
                  );
                  const inSnapped = Boolean(
                    isWireActivelyShown &&
                      wirePatch?.snapTarget &&
                      expIn &&
                      wirePatch.snapTarget.nodeId === expIn.targetNodeId &&
                      wirePatch.snapTarget.portId === expIn.targetPort,
                  );
                  const outSnapped = Boolean(
                    isWireActivelyShown &&
                      wirePatch?.snapTarget &&
                      expOut &&
                      wirePatch.snapTarget.nodeId === expOut.sourceNodeId &&
                      wirePatch.snapTarget.portId === expOut.sourcePort,
                  );

                  return (
                    <div key={rowIdx} class="nl-port-row">
                      <div class="nl-port-slot nl-port-slot-in">
                        {expIn && (
                          <button
                            type="button"
                            data-port-dir="in"
                            data-port-id={expIn.portId}
                            class={`nl-port-btn nl-port-${inDataType} ${inConnected ? 'is-connected' : ''} ${inCompatible ? 'is-compatible' : ''} ${inSnapped ? 'is-snap-target' : ''}`}
                            aria-label={`Baked input ${expIn.label} on ${frame.title}`}
                            title={expIn.label}
                            onPointerDown={(event) =>
                              onPortPointerDown(event, expIn.targetNodeId, expIn.targetPort, 'in')
                            }
                            onClick={(event) =>
                              onPortClick(event, expIn.targetNodeId, expIn.targetPort, 'in')
                            }
                          >
                            <span class={`nl-port-socket ${expIn.kind === 'exec' ? 'is-exec' : ''}`} />
                            <span class="nl-port-label">{expIn.label}</span>
                          </button>
                        )}
                      </div>
                      <div class="nl-port-slot nl-port-slot-out">
                        {expOut && (
                          <button
                            type="button"
                            data-port-dir="out"
                            data-port-id={expOut.portId}
                            class={`nl-port-btn nl-port-${outDataType} ${outConnected ? 'is-connected' : ''} ${outCompatible ? 'is-compatible' : ''} ${outSnapped ? 'is-snap-target' : ''}`}
                            aria-label={`Baked output ${expOut.label} on ${frame.title}`}
                            title={expOut.label}
                            onPointerDown={(event) =>
                              onPortPointerDown(event, expOut.sourceNodeId, expOut.sourcePort, 'out')
                            }
                            onClick={(event) =>
                              onPortClick(event, expOut.sourceNodeId, expOut.sourcePort, 'out')
                            }
                          >
                            <span class="nl-port-label">{expOut.label}</span>
                            <span class={`nl-port-socket ${expOut.kind === 'exec' ? 'is-exec' : ''}`} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}

      {/* HTML Node Cards Layer (Hide nodes collapsed inside Baked Frames) */}
      {displayNodes
        .filter((node) => !bakedFrameByChildId.has(node.id))
        .map((node) => {
          const def = getLogicNodeDefinition(node.type);
          const category = getLogicNodeCategory(node.type);
          const marker = CATEGORY_MARKERS[category];
          const { inputs, outputs } = getLogicNodePorts(node.type);
          const rowCount = Math.max(1, inputs.length, outputs.length);
          const summary = getLogicNodeSummary(
            node,
            scopedAstNodes,
            availableVariables,
            themes,
            animations,
            pages,
            components,
            activeGraph,
          );
          const isSourceNode = isSourceLogicNodeType(node.type);
          const diagCounts = diagnosticsByNodeId.get(node.id);
          const isSelected = selectedNodeId === node.id || selectedNodeIds.includes(node.id);
          const isGuideOpen = openGuideNodeId === node.id;

          return (
            <article
              key={node.id}
              data-logic-node-id={node.id}
              class={`nl-node-card nl-cat-${category} ${isSelected ? 'is-selected' : ''} ${isGuideOpen ? 'has-guide-open' : ''} ${diagCounts?.errors ? 'has-error' : ''}`}
              style={{
                width: `${LOGIC_NODE_WIDTH}px`,
                transform: `translate(${node.x}px, ${node.y}px)`,
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onSelectFrameId(null);
                onSelectConnectionId(null);
                if (event.shiftKey) {
                  onSelectNodeIds((prev) => {
                    const base = prev.length > 0 ? prev : selectedNodeId ? [selectedNodeId] : [];
                    return base.includes(node.id)
                      ? base.filter((id) => id !== node.id)
                      : [...base, node.id];
                  });
                  onSelectNodeId(node.id);
                } else if (selectedNodeIds.length > 1 && selectedNodeIds.includes(node.id)) {
                  onSelectNodeId(node.id);
                } else {
                  onSelectNodeId(node.id);
                  onSelectNodeIds([node.id]);
                }
                if (openGuideNodeId && openGuideNodeId !== node.id) {
                  onSetOpenGuideNodeId(null);
                }
              }}
            >
              <header
                class="nl-node-header"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  onSelectFrameId(null);
                  onSelectConnectionId(null);
                  onSetInspectorTab('node');
                  if (event.shiftKey) {
                    onSelectNodeIds((prev) => {
                      const base = prev.length > 0 ? prev : selectedNodeId ? [selectedNodeId] : [];
                      return base.includes(node.id)
                        ? base.filter((id) => id !== node.id)
                        : [...base, node.id];
                    });
                    onSelectNodeId(node.id);
                    return;
                  }
                  const alreadyMultiSelected =
                    selectedNodeIds.length > 1 && selectedNodeIds.includes(node.id);
                  const dragIds = alreadyMultiSelected ? selectedNodeIds : [node.id];
                  onSelectNodeId(node.id);
                  if (!alreadyMultiSelected) {
                    onSelectNodeIds([node.id]);
                  }
                  onSetNodeDrag({
                    nodeIds: dragIds,
                    pointerId: event.pointerId,
                    startClientX: event.clientX,
                    startClientY: event.clientY,
                    dx: 0,
                    dy: 0,
                  });
                }}
              >
                <span class="nl-node-marker" aria-hidden="true">{marker.glyph}</span>
                <strong class="nl-node-title">{def?.label ?? node.type}</strong>
                <button
                  type="button"
                  class={`nl-node-guide-btn ${isGuideOpen ? 'is-active' : ''}`}
                  aria-label={`Connection guide for ${def?.label ?? node.type}`}
                  aria-expanded={isGuideOpen}
                  title="Connection guide: see what connects IN and OUT"
                  data-testid={`nl-guide-btn-${node.id}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectNodeId(node.id);
                    onSetOpenGuideNodeId((current) => (current === node.id ? null : node.id));
                  }}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true" class="nl-guide-bulb-svg">
                    <path
                      d="M8 1.75a4.25 4.25 0 0 0-2.46 7.71c.48.35.76.89.76 1.48v.31h3.4v-.31c0-.59.28-1.13.76-1.48A4.25 4.25 0 0 0 8 1.75Z"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.35"
                      stroke-linejoin="round"
                    />
                    <path
                      d="M6.45 12.85h3.1M6.9 14.35h2.2"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.35"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
                {diagCounts?.errors ? (
                  <span class="nl-node-diag is-error" title={`${diagCounts.errors} validation error(s)`}>
                    !{diagCounts.errors}
                  </span>
                ) : diagCounts?.warnings ? (
                  <span class="nl-node-diag is-warning" title={`${diagCounts.warnings} warning(s)`}>
                    !{diagCounts.warnings}
                  </span>
                ) : null}
              </header>

              {isSourceNode ? (
                <NodeLogicInlineSourcePicker
                  activeGraph={activeGraph}
                  node={node}
                  pages={pages}
                  components={components}
                  scopedAstNodes={scopedAstNodes}
                  themes={themes}
                  onCommitGraphUpdate={onCommitGraphUpdate}
                />
              ) : (
                <div class="nl-node-subtitle" title={summary}>
                  {summary}
                </div>
              )}

              <div class="nl-node-ports">
                {Array.from({ length: rowCount }).map((_, rowIdx) => {
                  const inPort = inputs[rowIdx];
                  const outPort = outputs[rowIdx];

                  const inConnected = Boolean(inPort && connectedPortKeys.has(`${node.id}:${inPort.id}`));
                  const outConnected = Boolean(outPort && connectedPortKeys.has(`${node.id}:${outPort.id}`));

                  const inCompatible = Boolean(
                    isWireActivelyShown
                    && wirePatch
                    && inPort
                    && canConnectLogicPorts(
                      activeGraph,
                      wirePatch.anchorNodeId,
                      wirePatch.anchorPortId,
                      node.id,
                      inPort.id,
                      wirePatch.detachedConnection?.id,
                    ).ok,
                  );
                  const outCompatible = Boolean(
                    isWireActivelyShown
                    && wirePatch
                    && outPort
                    && canConnectLogicPorts(
                      activeGraph,
                      wirePatch.anchorNodeId,
                      wirePatch.anchorPortId,
                      node.id,
                      outPort.id,
                      wirePatch.detachedConnection?.id,
                    ).ok,
                  );

                  const inSnapped = Boolean(
                    isWireActivelyShown
                    && wirePatch?.snapTarget
                    && inPort
                    && wirePatch.snapTarget.nodeId === node.id
                    && wirePatch.snapTarget.portId === inPort.id,
                  );
                  const outSnapped = Boolean(
                    isWireActivelyShown
                    && wirePatch?.snapTarget
                    && outPort
                    && wirePatch.snapTarget.nodeId === node.id
                    && wirePatch.snapTarget.portId === outPort.id,
                  );

                  return (
                    <div key={rowIdx} class="nl-port-row">
                      <div class="nl-port-slot nl-port-slot-in">
                        {inPort && (
                          <button
                            type="button"
                            data-port-dir="in"
                            data-port-id={inPort.id}
                            class={`nl-port-btn nl-port-${inPort.dataType} ${inConnected ? 'is-connected' : ''} ${inCompatible ? 'is-compatible' : ''} ${inSnapped ? 'is-snap-target' : ''} ${
                              isWireActivelyShown && wirePatch?.anchorNodeId === node.id && wirePatch?.anchorPortId === inPort.id ? 'is-source' : ''
                            }`}
                            title={
                              inConnected
                                ? `Drag to disconnect or re-patch ${inPort.label}`
                                : `Connect to ${inPort.label} (${inPort.dataType})`
                            }
                            aria-label={`Input port ${inPort.label} (${inPort.dataType}) on ${def?.label ?? node.type}`}
                            onPointerDown={(event) => onPortPointerDown(event, node.id, inPort.id, 'in')}
                            onClick={(event) => onPortClick(event, node.id, inPort.id, 'in')}
                          >
                            <span class={`nl-port-socket ${inPort.dataType === 'exec' ? 'is-exec' : ''}`} />
                            <span class="nl-port-label">{inPort.label}</span>
                          </button>
                        )}
                      </div>

                      <div class="nl-port-slot nl-port-slot-out">
                        {outPort && (
                          <button
                            type="button"
                            data-port-dir="out"
                            data-port-id={outPort.id}
                            class={`nl-port-btn nl-port-${outPort.dataType} ${outConnected ? 'is-connected' : ''} ${outCompatible ? 'is-compatible' : ''} ${outSnapped ? 'is-snap-target' : ''} ${
                              isWireActivelyShown && wirePatch?.anchorNodeId === node.id && wirePatch?.anchorPortId === outPort.id ? 'is-source' : ''
                            }`}
                            title={`Drag from ${outPort.label} (${outPort.dataType}) to connect`}
                            aria-label={`Output port ${outPort.label} (${outPort.dataType}) on ${def?.label ?? node.type}`}
                            onPointerDown={(event) => onPortPointerDown(event, node.id, outPort.id, 'out')}
                            onClick={(event) => onPortClick(event, node.id, outPort.id, 'out')}
                          >
                            <span class="nl-port-label">{outPort.label}</span>
                            <span class={`nl-port-socket ${outPort.dataType === 'exec' ? 'is-exec' : ''}`} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}

      {activeGraph.nodes.length === 0 && (
        <div class="nl-empty-graph-hint">
          Click any node in the left palette to add it to “{activeGraph.name}”.
        </div>
      )}

      {marqueeRect && (
        <div
          class="nl-marquee-box"
          data-testid="nl-marquee-box"
          aria-hidden="true"
          style={{
            transform: `translate(${marqueeRect.x}px, ${marqueeRect.y}px)`,
            width: `${marqueeRect.width}px`,
            height: `${marqueeRect.height}px`,
          }}
        />
      )}
    </div>
  );
}
