/**
 * Smart Logic Frame creation, editing, baking, unbaking, preset persistence, and deletion hook
 * for NodeLogicWorkspace.
 */

import type { RefObject } from 'preact';
import type { StateUpdater } from 'preact/hooks';
import { useCallback } from 'preact/hooks';
import type {
  FolioProject,
  LogicFrame,
  LogicFramePreset,
  LogicGraph,
} from '../../core/document/types';
import {
  BAKED_FRAME_NODE_WIDTH,
  bakeLogicFrame,
  createLogicFramePresetFromFrame,
  instantiateLogicFramePreset,
  saveStoredLogicFramePresets,
  unbakeLogicFrame,
  type LogicDiagnostic,
} from '../../engines/prototype';
import {
  computeNextNodePosition,
  createFrameInGraph,
  removeFrameFromGraph,
  updateFrameInGraph,
  type LogicViewportTransform,
} from './nodeLogicGraphHelpers';
import type { NodeLogicInspectorTab } from './NodeLogicInspector';

type SetState<T> = (value: StateUpdater<T>) => void;

export interface UseNodeLogicFrameActionsArgs {
  readonly project: FolioProject;
  readonly activeGraph: LogicGraph | null;
  readonly stageRef: RefObject<HTMLDivElement>;
  readonly viewport: LogicViewportTransform;
  readonly selectedNodeId: string | null;
  readonly selectedNodeIds: readonly string[];
  readonly savedFramePresets: readonly LogicFramePreset[];
  readonly setSavedFramePresets: SetState<LogicFramePreset[]>;
  readonly setSelectedFrameId: SetState<string | null>;
  readonly setSelectedNodeId: SetState<string | null>;
  readonly setSelectedNodeIds: SetState<string[]>;
  readonly setSelectedConnectionId: SetState<string | null>;
  readonly setFrameBakeErrors: SetState<readonly LogicDiagnostic[]>;
  readonly setInspectorTab: SetState<NodeLogicInspectorTab>;
  readonly setPresetsOpen: SetState<boolean>;
  readonly commitGraphUpdate: (nextGraph: LogicGraph, description: string) => void;
  readonly onNotice: (message: string) => void;
}

export function useNodeLogicFrameActions({
  project,
  activeGraph,
  stageRef,
  viewport,
  selectedNodeId,
  selectedNodeIds,
  savedFramePresets,
  setSavedFramePresets,
  setSelectedFrameId,
  setSelectedNodeId,
  setSelectedNodeIds,
  setSelectedConnectionId,
  setFrameBakeErrors,
  setInspectorTab,
  setPresetsOpen,
  commitGraphUpdate,
  onNotice,
}: UseNodeLogicFrameActionsArgs) {
  const handleCreateOrWrapFrame = useCallback(() => {
    if (!activeGraph) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const centerWorld = rect
      ? {
          x: Math.round((rect.width / 2 - viewport.panX) / viewport.zoom - 150),
          y: Math.round((rect.height / 2 - viewport.panY) / viewport.zoom - 95),
        }
      : { x: 140, y: 100 };
    const candidateIds =
      selectedNodeIds.length > 0
        ? selectedNodeIds
        : selectedNodeId
          ? [selectedNodeId]
          : [];
    const { graph: nextGraph, frame } = createFrameInGraph(activeGraph, {
      childNodeIds: candidateIds,
      fallbackOrigin: centerWorld,
    });
    commitGraphUpdate(
      nextGraph,
      candidateIds.length > 0 ? `Wrap ${candidateIds.length} node(s) in Logic Frame` : 'Create empty Logic Frame',
    );
    setSelectedFrameId(frame.id);
    setSelectedNodeId(null);
    setSelectedNodeIds([]);
    setSelectedConnectionId(null);
    setFrameBakeErrors([]);
    setInspectorTab('node');
    onNotice(
      candidateIds.length > 0
        ? `Wrapped ${candidateIds.length} node${candidateIds.length === 1 ? '' : 's'} into "${frame.title}".`
        : `Created empty Smart Logic Frame "${frame.title}". Drag nodes inside to group.`,
    );
  }, [
    activeGraph,
    stageRef,
    selectedNodeIds,
    selectedNodeId,
    viewport,
    commitGraphUpdate,
    setSelectedFrameId,
    setSelectedNodeId,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setFrameBakeErrors,
    setInspectorTab,
    onNotice,
  ]);

  const handleUpdateFrame = useCallback(
    (frameId: string, patch: Partial<Pick<LogicFrame, 'title' | 'color' | 'exposedParams'>>) => {
      if (!activeGraph) return;
      commitGraphUpdate(updateFrameInGraph(activeGraph, frameId, patch), 'Update Smart Logic Frame');
    },
    [activeGraph, commitGraphUpdate],
  );

  const handleBakeFrame = useCallback(
    (frameId: string) => {
      if (!activeGraph) return;
      const result = bakeLogicFrame(activeGraph, frameId, project);
      if (!result.ok) {
        setFrameBakeErrors(result.errors);
        setSelectedFrameId(frameId);
        setSelectedNodeId(null);
        setInspectorTab('node');
        onNotice(result.errors[0]?.message ?? 'Cannot bake Logic Frame due to validation errors.');
        return;
      }
      setFrameBakeErrors([]);
      commitGraphUpdate(result.graph, `Bake Logic Frame "${result.frame.title}"`);
      setSelectedFrameId(frameId);
      setSelectedNodeId(null);
      setSelectedNodeIds([]);
      setSelectedConnectionId(null);
      setInspectorTab('node');
      if (result.warnings.length > 0) {
        onNotice(
          `Baked "${result.frame.title}" (${result.warnings.length} portability warning${result.warnings.length === 1 ? '' : 's'} in Diagnostics).`,
        );
      } else {
        onNotice(
          `Baked "${result.frame.title}" into a compiled function block (${result.frame.bakedData?.compiledPlan.steps.length ?? 0} steps).`,
        );
      }
    },
    [
      activeGraph,
      project,
      commitGraphUpdate,
      setFrameBakeErrors,
      setSelectedFrameId,
      setSelectedNodeId,
      setSelectedNodeIds,
      setSelectedConnectionId,
      setInspectorTab,
      onNotice,
    ],
  );

  const handleUnbakeFrame = useCallback(
    (frameId: string) => {
      if (!activeGraph) return;
      const target = (activeGraph.frames ?? []).find((f) => f.id === frameId);
      if (!target) return;
      const nextGraph = unbakeLogicFrame(activeGraph, frameId);
      setFrameBakeErrors([]);
      commitGraphUpdate(nextGraph, `Unbake Logic Frame "${target.title}"`);
      setSelectedFrameId(frameId);
      setInspectorTab('node');
      onNotice(`Unbaked "${target.title}" for visual editing.`);
    },
    [activeGraph, commitGraphUpdate, setFrameBakeErrors, setSelectedFrameId, setInspectorTab, onNotice],
  );

  const handleSaveFramePreset = useCallback(
    (frameId: string) => {
      if (!activeGraph) return;
      const target = (activeGraph.frames ?? []).find((f) => f.id === frameId);
      if (!target) return;
      const preset = createLogicFramePresetFromFrame(activeGraph, target);
      const nextPresets = [
        preset,
        ...savedFramePresets.filter((item) => item.name.toLowerCase() !== preset.name.toLowerCase()),
      ].slice(0, 64);
      setSavedFramePresets(nextPresets);
      saveStoredLogicFramePresets(nextPresets);
      onNotice(`Saved "${preset.name}" to Presets menu.`);
    },
    [activeGraph, savedFramePresets, setSavedFramePresets, onNotice],
  );

  const handleInsertSavedFramePreset = useCallback(
    (preset: LogicFramePreset) => {
      setPresetsOpen(false);
      if (!activeGraph) return;
      const rect = stageRef.current?.getBoundingClientRect();
      const baseOrigin = rect
        ? {
            x: Math.round((rect.width / 2 - viewport.panX) / viewport.zoom - BAKED_FRAME_NODE_WIDTH / 2),
            y: Math.round((rect.height / 2 - viewport.panY) / viewport.zoom - 70),
          }
        : computeNextNodePosition(activeGraph);
      const insertOrigin = { ...baseOrigin };
      const existingFrames = activeGraph.frames ?? [];
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const collidesFrame = existingFrames.some(
          (f) =>
            Math.abs(f.bounds.x - insertOrigin.x) < BAKED_FRAME_NODE_WIDTH + 16 &&
            Math.abs(f.bounds.y - insertOrigin.y) < 168,
        );
        const collidesNode = activeGraph.nodes.some(
          (n) =>
            Math.abs(n.x - insertOrigin.x) < BAKED_FRAME_NODE_WIDTH &&
            Math.abs(n.y - insertOrigin.y) < 140,
        );
        if (!collidesFrame && !collidesNode) break;
        insertOrigin.y += 184;
      }
      const { graph: nextGraph, frame } = instantiateLogicFramePreset(activeGraph, preset, insertOrigin);
      commitGraphUpdate(nextGraph, `Insert Baked Frame preset "${preset.name}"`);
      setSelectedFrameId(frame.id);
      setSelectedNodeId(null);
      setSelectedNodeIds([]);
      setSelectedConnectionId(null);
      setFrameBakeErrors([]);
      setInspectorTab('node');
      onNotice(`Inserted independent "${frame.title}" instance. Wire any Event into its input port.`);
    },
    [
      activeGraph,
      stageRef,
      viewport,
      commitGraphUpdate,
      setPresetsOpen,
      setSelectedFrameId,
      setSelectedNodeId,
      setSelectedNodeIds,
      setSelectedConnectionId,
      setFrameBakeErrors,
      setInspectorTab,
      onNotice,
    ],
  );

  const handleDeleteSavedFramePreset = useCallback(
    (presetId: string) => {
      const next = savedFramePresets.filter((item) => item.id !== presetId);
      setSavedFramePresets(next);
      saveStoredLogicFramePresets(next);
      onNotice('Removed saved Frame preset.');
    },
    [savedFramePresets, setSavedFramePresets, onNotice],
  );

  const handleDeleteFrame = useCallback(
    (frameId: string, deleteChildren = false) => {
      if (!activeGraph) return;
      const target = (activeGraph.frames ?? []).find((f) => f.id === frameId);
      commitGraphUpdate(
        removeFrameFromGraph(activeGraph, frameId, deleteChildren),
        deleteChildren ? 'Delete Baked Logic Frame' : 'Unwrap Logic Frame',
      );
      setSelectedFrameId(null);
      setFrameBakeErrors([]);
      onNotice(
        deleteChildren
          ? `Deleted baked frame "${target?.title ?? 'Frame'}" and its internal nodes.`
          : `Unwrapped "${target?.title ?? 'Frame'}" (internal nodes preserved).`,
      );
    },
    [activeGraph, commitGraphUpdate, setSelectedFrameId, setFrameBakeErrors, onNotice],
  );

  return {
    handleCreateOrWrapFrame,
    handleUpdateFrame,
    handleBakeFrame,
    handleUnbakeFrame,
    handleSaveFramePreset,
    handleInsertSavedFramePreset,
    handleDeleteSavedFramePreset,
    handleDeleteFrame,
  };
}
