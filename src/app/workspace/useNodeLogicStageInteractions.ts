/**
 * Pointer drag, marquee selection, frame dragging, canvas panning, wire patching/unplugging,
 * and keyboard shortcut handlers for NodeLogicWorkspace.
 */

import type { MutableRef, StateUpdater } from 'preact/hooks';
import { useEffect } from 'preact/hooks';
import type { LogicFrame, LogicGraph, LogicNode } from '../../core/document/types';
import {
  addConnectionToGraph,
  findSnapLogicPort,
  getLogicNodeIdsInMarquee,
  moveFrameWithChildrenInGraph,
  moveNodesInGraph,
  normalizeLogicMarqueeRect,
  removeConnectionFromGraph,
  removeNodeFromGraph,
  removeNodesFromGraph,
  repatchConnectionInGraph,
  resolveLogicPortWorldPosition,
  syncNodeFrameMembershipAfterDrag,
  type LogicPoint,
  type LogicViewportTransform,
} from './nodeLogicGraphHelpers';
import type { NodeLogicInspectorTab } from './NodeLogicInspector';
import {
  DRAG_ACTIVATION_THRESHOLD_PX,
  WIRE_SNAP_RADIUS_WORLD,
  type FrameDragState,
  type MarqueeDragState,
  type NodeDragState,
  type PanDragState,
  type WireLiftCandidate,
  type WirePatchState,
} from './nodeLogicWorkspaceTypes';

type SetState<T> = (value: StateUpdater<T>) => void;

export interface UseNodeLogicStageInteractionsArgs {
  readonly activeGraph: LogicGraph | null;
  readonly viewport: LogicViewportTransform;
  readonly setViewport: SetState<LogicViewportTransform>;
  readonly displayNodes: readonly LogicNode[];
  readonly displayNodesById: ReadonlyMap<string, LogicNode>;
  readonly displayFrames: readonly LogicFrame[];
  readonly bakedFrameByChildId: ReadonlyMap<string, LogicFrame>;
  readonly nodeDrag: NodeDragState | null;
  readonly setNodeDrag: SetState<NodeDragState | null>;
  readonly marqueeDrag: MarqueeDragState | null;
  readonly setMarqueeDrag: SetState<MarqueeDragState | null>;
  readonly frameDrag: FrameDragState | null;
  readonly setFrameDrag: SetState<FrameDragState | null>;
  readonly panDrag: PanDragState | null;
  readonly setPanDrag: SetState<PanDragState | null>;
  readonly setSpacePanHeld: SetState<boolean>;
  readonly wirePatch: WirePatchState | null;
  readonly setWirePatch: SetState<WirePatchState | null>;
  readonly wireLiftCandidate: WireLiftCandidate | null;
  readonly setWireLiftCandidate: SetState<WireLiftCandidate | null>;
  readonly selectedNodeId: string | null;
  readonly setSelectedNodeId: SetState<string | null>;
  readonly selectedNodeIds: readonly string[];
  readonly setSelectedNodeIds: SetState<string[]>;
  readonly selectedFrameId: string | null;
  readonly setSelectedFrameId: SetState<string | null>;
  readonly selectedConnectionId: string | null;
  readonly setSelectedConnectionId: SetState<string | null>;
  readonly openGuideNodeId: string | null;
  readonly setOpenGuideNodeId: SetState<string | null>;
  readonly presetsOpen: boolean;
  readonly setPresetsOpen: SetState<boolean>;
  readonly setInspectorTab: SetState<NodeLogicInspectorTab>;
  readonly suppressNextPortClickRef: MutableRef<boolean>;
  readonly suppressContextMenuRef: MutableRef<boolean>;
  readonly screenToWorld: (clientX: number, clientY: number) => LogicPoint;
  readonly commitGraphUpdate: (nextGraph: LogicGraph, description: string) => void;
  readonly handleCreateOrWrapFrame: () => void;
  readonly handleDeleteFrame: (frameId: string, deleteChildren?: boolean) => void;
  readonly onNotice: (message: string) => void;
}

export function useNodeLogicStageInteractions({
  activeGraph,
  viewport,
  setViewport,
  displayNodes,
  displayNodesById,
  displayFrames,
  bakedFrameByChildId,
  nodeDrag,
  setNodeDrag,
  marqueeDrag,
  setMarqueeDrag,
  frameDrag,
  setFrameDrag,
  panDrag,
  setPanDrag,
  setSpacePanHeld,
  wirePatch,
  setWirePatch,
  wireLiftCandidate,
  setWireLiftCandidate,
  selectedNodeId,
  setSelectedNodeId,
  selectedNodeIds,
  setSelectedNodeIds,
  selectedFrameId,
  setSelectedFrameId,
  selectedConnectionId,
  setSelectedConnectionId,
  openGuideNodeId,
  setOpenGuideNodeId,
  presetsOpen,
  setPresetsOpen,
  setInspectorTab,
  suppressNextPortClickRef,
  suppressContextMenuRef,
  screenToWorld,
  commitGraphUpdate,
  handleCreateOrWrapFrame,
  handleDeleteFrame,
  onNotice,
}: UseNodeLogicStageInteractionsArgs) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || target?.isContentEditable
      ) {
        return;
      }
      setSpacePanHeld(true);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanHeld(false);
    };
    const handleBlur = () => setSpacePanHeld(false);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [setSpacePanHeld]);

  // Global pointer tracking for smooth multi-node dragging, marquee selection, frame dragging, panning, and wires
  useEffect(() => {
    if (!nodeDrag && !marqueeDrag && !frameDrag && !panDrag && !wirePatch && !wireLiftCandidate) return;

    const handlePointerMove = (event: PointerEvent) => {
      if (nodeDrag && event.pointerId === nodeDrag.pointerId) {
        const dx = Math.round((event.clientX - nodeDrag.startClientX) / viewport.zoom);
        const dy = Math.round((event.clientY - nodeDrag.startClientY) / viewport.zoom);
        setNodeDrag((current) => (current ? { ...current, dx, dy } : null));
        return;
      }

      if (marqueeDrag && event.pointerId === marqueeDrag.pointerId) {
        const currentWorld = screenToWorld(event.clientX, event.clientY);
        const dist = Math.hypot(
          event.clientX - marqueeDrag.startClientX,
          event.clientY - marqueeDrag.startClientY,
        );
        const hasDragged = marqueeDrag.hasDragged || dist >= DRAG_ACTIVATION_THRESHOLD_PX;
        setMarqueeDrag((current) =>
          current
            ? {
                ...current,
                currentWorld,
                hasDragged,
              }
            : null,
        );
        if (hasDragged && activeGraph) {
          const rect = normalizeLogicMarqueeRect(marqueeDrag.startWorld, currentWorld);
          const hiddenIds = new Set(bakedFrameByChildId.keys());
          const hits = getLogicNodeIdsInMarquee(displayNodes, rect, hiddenIds);
          const nextSelected = marqueeDrag.additive
            ? Array.from(new Set([...marqueeDrag.baseSelection, ...hits]))
            : hits;
          setSelectedNodeIds(nextSelected);
          setSelectedNodeId(nextSelected[0] ?? null);
          setSelectedFrameId(null);
          setSelectedConnectionId(null);
        }
        return;
      }

      if (frameDrag && event.pointerId === frameDrag.pointerId) {
        const dx = Math.round((event.clientX - frameDrag.startClientX) / viewport.zoom);
        const dy = Math.round((event.clientY - frameDrag.startClientY) / viewport.zoom);
        setFrameDrag((current) => (current ? { ...current, dx, dy } : null));
        return;
      }

      if (panDrag && event.pointerId === panDrag.pointerId) {
        const dx = event.clientX - panDrag.startClientX;
        const dy = event.clientY - panDrag.startClientY;
        if (Math.hypot(dx, dy) > 4) {
          suppressContextMenuRef.current = true;
        }
        setViewport((current) => ({
          ...current,
          panX: Math.round(panDrag.originPanX + dx),
          panY: Math.round(panDrag.originPanY + dy),
        }));
        return;
      }

      if (wireLiftCandidate && event.pointerId === wireLiftCandidate.pointerId && activeGraph) {
        const dist = Math.hypot(
          event.clientX - wireLiftCandidate.startClientX,
          event.clientY - wireLiftCandidate.startClientY,
        );
        if (dist >= DRAG_ACTIVATION_THRESHOLD_PX) {
          const pointerWorld = screenToWorld(event.clientX, event.clientY);
          const conn = wireLiftCandidate.connection;
          const snapTarget = findSnapLogicPort(
            activeGraph,
            displayNodes,
            conn.sourceNodeId,
            conn.sourcePortId,
            pointerWorld,
            WIRE_SNAP_RADIUS_WORLD,
            conn.id,
            displayFrames,
          );
          setWireLiftCandidate(null);
          setWirePatch({
            mode: 'drag',
            pointerId: event.pointerId,
            startClientX: wireLiftCandidate.startClientX,
            startClientY: wireLiftCandidate.startClientY,
            hasDragged: true,
            anchorNodeId: conn.sourceNodeId,
            anchorPortId: conn.sourcePortId,
            anchorDirection: 'out',
            pointerWorld,
            snapTarget,
            detachedConnection: conn,
          });
        }
        return;
      }

      if (wirePatch) {
        if (wirePatch.mode === 'drag' && wirePatch.pointerId !== null && event.pointerId !== wirePatch.pointerId) {
          return;
        }
        const pointerWorld = screenToWorld(event.clientX, event.clientY);
        const dist = Math.hypot(event.clientX - wirePatch.startClientX, event.clientY - wirePatch.startClientY);
        const hasDragged = wirePatch.hasDragged || (wirePatch.mode === 'drag' && dist >= DRAG_ACTIVATION_THRESHOLD_PX);
        const snapTarget = activeGraph
          ? findSnapLogicPort(
              activeGraph,
              displayNodes,
              wirePatch.anchorNodeId,
              wirePatch.anchorPortId,
              pointerWorld,
              WIRE_SNAP_RADIUS_WORLD,
              wirePatch.detachedConnection?.id,
              displayFrames,
            )
          : null;
        setWirePatch((current) =>
          current
            ? {
                ...current,
                hasDragged,
                pointerWorld,
                snapTarget,
              }
            : null,
        );
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (nodeDrag && event.pointerId === nodeDrag.pointerId) {
        if (activeGraph && (nodeDrag.dx !== 0 || nodeDrag.dy !== 0)) {
          let nextGraph = moveNodesInGraph(activeGraph, nodeDrag.nodeIds, nodeDrag.dx, nodeDrag.dy);
          for (const movedId of nodeDrag.nodeIds) {
            nextGraph = syncNodeFrameMembershipAfterDrag(nextGraph, movedId);
          }
          commitGraphUpdate(
            nextGraph,
            nodeDrag.nodeIds.length > 1 ? 'Move logic nodes' : 'Move logic node',
          );
        }
        setNodeDrag(null);
      }

      if (marqueeDrag && event.pointerId === marqueeDrag.pointerId) {
        setMarqueeDrag(null);
      }

      if (frameDrag && event.pointerId === frameDrag.pointerId) {
        if (activeGraph && (frameDrag.dx !== 0 || frameDrag.dy !== 0)) {
          const nextGraph = moveFrameWithChildrenInGraph(
            activeGraph,
            frameDrag.frameId,
            frameDrag.dx,
            frameDrag.dy,
          );
          commitGraphUpdate(nextGraph, 'Move Smart Logic Frame');
        }
        setFrameDrag(null);
      }

      if (panDrag && event.pointerId === panDrag.pointerId) {
        setPanDrag(null);
      }

      if (wireLiftCandidate && event.pointerId === wireLiftCandidate.pointerId) {
        // Short click on wire without dragging selects it for inspection
        setSelectedConnectionId(wireLiftCandidate.connection.id);
        setSelectedNodeId(null);
        setInspectorTab('node');
        setWireLiftCandidate(null);
      }

      if (wirePatch && wirePatch.mode === 'drag' && event.pointerId === wirePatch.pointerId) {
        if (!wirePatch.hasDragged) {
          if (wirePatch.detachedConnection) {
            // Short tap on a connected input selects its incoming wire without unplugging
            setSelectedConnectionId(wirePatch.detachedConnection.id);
            setSelectedNodeId(null);
            setInspectorTab('node');
            setWirePatch(null);
            suppressNextPortClickRef.current = true;
          } else {
            // Quick click on an unwired socket falls back gracefully to click-to-connect mode
            setWirePatch({
              ...wirePatch,
              mode: 'click',
              pointerId: null,
              hasDragged: false,
            });
            suppressNextPortClickRef.current = true;
          }
          return;
        }

        // Completed a real drag gesture
        suppressNextPortClickRef.current = true;
        if (activeGraph) {
          const finalPointer = screenToWorld(event.clientX, event.clientY);
          const finalSnap =
            wirePatch.snapTarget
            ?? findSnapLogicPort(
              activeGraph,
              displayNodes,
              wirePatch.anchorNodeId,
              wirePatch.anchorPortId,
              finalPointer,
              WIRE_SNAP_RADIUS_WORLD,
              wirePatch.detachedConnection?.id,
              displayFrames,
            );

          if (wirePatch.detachedConnection) {
            const detached = wirePatch.detachedConnection;
            if (finalSnap) {
              if (
                finalSnap.nodeId === detached.targetNodeId
                && finalSnap.portId === detached.targetPortId
              ) {
                // Dropped back on the exact same port — keep existing wire untouched
              } else {
                const res = repatchConnectionInGraph(
                  activeGraph,
                  detached.id,
                  finalSnap.nodeId,
                  finalSnap.portId,
                );
                if (res.ok) {
                  commitGraphUpdate(res.graph, 'Re-patch logic wire');
                  setSelectedConnectionId(res.connection.id);
                  setSelectedNodeId(null);
                } else {
                  onNotice(res.reason);
                }
              }
            } else {
              // Dropped onto open canvas — disconnect the wire!
              commitGraphUpdate(removeConnectionFromGraph(activeGraph, detached.id), 'Disconnect logic wire');
              setSelectedConnectionId(null);
              onNotice('Disconnected logic wire.');
            }
          } else if (finalSnap) {
            const res = addConnectionToGraph(
              activeGraph,
              wirePatch.anchorNodeId,
              wirePatch.anchorPortId,
              finalSnap.nodeId,
              finalSnap.portId,
            );
            if (res.ok) {
              commitGraphUpdate(res.graph, 'Connect logic ports');
              setSelectedConnectionId(res.connection.id);
              setSelectedNodeId(null);
            } else {
              onNotice(res.reason);
            }
          }
        }
        setWirePatch(null);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [
    nodeDrag,
    marqueeDrag,
    frameDrag,
    panDrag,
    wirePatch,
    wireLiftCandidate,
    viewport.zoom,
    activeGraph,
    displayNodes,
    displayFrames,
    bakedFrameByChildId,
    commitGraphUpdate,
    screenToWorld,
    onNotice,
    setNodeDrag,
    setMarqueeDrag,
    setFrameDrag,
    setPanDrag,
    setViewport,
    setWireLiftCandidate,
    setWirePatch,
    setSelectedNodeIds,
    setSelectedNodeId,
    setSelectedFrameId,
    setSelectedConnectionId,
    setInspectorTab,
    suppressNextPortClickRef,
    suppressContextMenuRef,
  ]);

  // Start drag-and-patch (or unplug an already-connected input socket) on pointerdown
  const handlePortPointerDown = (
    event: PointerEvent,
    nodeId: string,
    portId: string,
    direction: 'in' | 'out',
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (!activeGraph) return;

    // If user already started click-mode wiring, let handlePortClick complete it
    if (wirePatch?.mode === 'click') return;

    const startPos = resolveLogicPortWorldPosition(
      displayNodesById,
      displayFrames,
      nodeId,
      portId,
      direction,
    );
    if (!startPos) return;

    // If grabbing an already-connected input port, lift its latest incoming wire so dragging detaches or re-patches it
    if (direction === 'in') {
      const incoming = activeGraph.connections.filter(
        (conn) => conn.targetNodeId === nodeId && conn.targetPortId === portId,
      );
      const latestIncoming = incoming[incoming.length - 1];
      if (latestIncoming) {
        setWirePatch({
          mode: 'drag',
          pointerId: event.pointerId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          hasDragged: false,
          anchorNodeId: latestIncoming.sourceNodeId,
          anchorPortId: latestIncoming.sourcePortId,
          anchorDirection: 'out',
          pointerWorld: startPos,
          snapTarget: null,
          detachedConnection: latestIncoming,
        });
        return;
      }
    }

    setWirePatch({
      mode: 'drag',
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      hasDragged: false,
      anchorNodeId: nodeId,
      anchorPortId: portId,
      anchorDirection: direction,
      pointerWorld: startPos,
      snapTarget: null,
    });
  };

  // Preserve accessible click-to-connect / keyboard Enter wiring alongside drag-and-patch
  const handlePortClick = (
    event: MouseEvent,
    nodeId: string,
    portId: string,
    direction: 'in' | 'out',
  ) => {
    event.stopPropagation();
    if (suppressNextPortClickRef.current) {
      suppressNextPortClickRef.current = false;
      return;
    }
    if (!activeGraph) return;

    if (!wirePatch) {
      const startPos = resolveLogicPortWorldPosition(
        displayNodesById,
        displayFrames,
        nodeId,
        portId,
        direction,
      );
      if (!startPos) return;
      setWirePatch({
        mode: 'click',
        pointerId: null,
        startClientX: event.clientX,
        startClientY: event.clientY,
        hasDragged: false,
        anchorNodeId: nodeId,
        anchorPortId: portId,
        anchorDirection: direction,
        pointerWorld: startPos,
        snapTarget: null,
      });
      return;
    }

    // Clicking the same port cancels pending wire cleanly
    if (wirePatch.anchorNodeId === nodeId && wirePatch.anchorPortId === portId) {
      setWirePatch(null);
      return;
    }

    const result = addConnectionToGraph(
      activeGraph,
      wirePatch.anchorNodeId,
      wirePatch.anchorPortId,
      nodeId,
      portId,
    );
    setWirePatch(null);
    if (!result.ok) {
      onNotice(result.reason);
      return;
    }
    commitGraphUpdate(result.graph, 'Connect logic ports');
    setSelectedConnectionId(result.connection.id);
    setSelectedNodeId(null);
    setSelectedFrameId(null);
  };

  // Keyboard delete / Escape / Ctrl+G or Shift+G wrap in Frame inside Node Logic stage
  const handleStageKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) {
      return;
    }
    if (event.key === 'Escape' && (wirePatch || wireLiftCandidate || openGuideNodeId || presetsOpen || marqueeDrag)) {
      event.preventDefault();
      setWirePatch(null);
      setWireLiftCandidate(null);
      setOpenGuideNodeId(null);
      setPresetsOpen(false);
      setMarqueeDrag(null);
      return;
    }
    if ((event.ctrlKey || event.metaKey || event.shiftKey) && event.key.toLowerCase() === 'g' && activeGraph) {
      event.preventDefault();
      handleCreateOrWrapFrame();
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && activeGraph) {
      if (selectedConnectionId) {
        event.preventDefault();
        commitGraphUpdate(removeConnectionFromGraph(activeGraph, selectedConnectionId), 'Delete logic connection');
        setSelectedConnectionId(null);
      } else if (selectedFrameId) {
        event.preventDefault();
        const frame = (activeGraph.frames ?? []).find((f) => f.id === selectedFrameId);
        handleDeleteFrame(selectedFrameId, Boolean(frame?.isBaked));
      } else if (selectedNodeIds.length > 1) {
        event.preventDefault();
        commitGraphUpdate(removeNodesFromGraph(activeGraph, selectedNodeIds), 'Delete logic nodes');
        setSelectedNodeId(null);
        setSelectedNodeIds([]);
      } else if (selectedNodeId) {
        event.preventDefault();
        commitGraphUpdate(removeNodeFromGraph(activeGraph, selectedNodeId), 'Delete logic node');
        setSelectedNodeId(null);
        setSelectedNodeIds((prev) => prev.filter((id) => id !== selectedNodeId));
      }
    }
  };

  return {
    handlePortPointerDown,
    handlePortClick,
    handleStageKeyDown,
  };
}
