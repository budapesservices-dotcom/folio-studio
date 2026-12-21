/**
 * Headless PrototypeRuntime lifecycle and smooth Set Layer transition playback hook
 * for NodeLogicWorkspace.
 */

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { FolioProject } from '../../core/document/types';
import {
  createPrototypeRuntime,
  type LogicNodeEventKind,
  type PrototypeNodeOverride,
  type PrototypeRuntime,
  type PrototypeRuntimeSnapshot,
} from '../../engines/prototype';

export interface UseNodeLogicRuntimeArgs {
  readonly project: FolioProject;
  readonly runtimeScope: 'page' | 'component' | 'project';
  readonly targetPageIdForRuntime: string;
  readonly targetComponentIdForRuntime: string | undefined;
  readonly onRuntimeSnapshotChange?: (
    snapshot: PrototypeRuntimeSnapshot | null,
    scope: 'page' | 'component' | 'project',
    targetId?: string,
  ) => void;
}

export interface UseNodeLogicRuntimeResult {
  readonly runtimeSnapshot: PrototypeRuntimeSnapshot | null;
  readonly handleRunMount: () => void;
  readonly handleTriggerNodeEvent: (targetAstNodeId: string, eventKind: LogicNodeEventKind) => void;
  readonly handleResetRuntime: () => void;
}

export function useNodeLogicRuntime({
  project,
  runtimeScope,
  targetPageIdForRuntime,
  targetComponentIdForRuntime,
  onRuntimeSnapshotChange,
}: UseNodeLogicRuntimeArgs): UseNodeLogicRuntimeResult {
  const runtimeRef = useRef<PrototypeRuntime | null>(null);
  const transitionFrameOverridesRef = useRef<Record<string, PrototypeNodeOverride>>({});
  const transitionRafRef = useRef<number | null>(null);
  const [runtimeSnapshot, setRuntimeSnapshot] = useState<PrototypeRuntimeSnapshot | null>(null);

  const cancelRuntimeTransitionPlayback = useCallback(() => {
    if (transitionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(transitionRafRef.current);
    }
    transitionRafRef.current = null;
  }, []);

  const commitRuntimeSnapshotWithTransitions = useCallback(
    (runtime: PrototypeRuntime, settledSnap: PrototypeRuntimeSnapshot) => {
      cancelRuntimeTransitionPlayback();
      const maxDurationMs = runtime.getMaxTransitionDurationMs();
      if (maxDurationMs <= 0 || typeof requestAnimationFrame !== 'function') {
        setRuntimeSnapshot(settledSnap);
        return;
      }
      let startTime: number | null = null;
      const tick = (ts: number) => {
        if (runtimeRef.current !== runtime) {
          transitionRafRef.current = null;
          return;
        }
        const now = typeof ts === 'number' ? ts : Date.now();
        if (startTime === null) startTime = now;
        const elapsed = Math.max(0, now - startTime);
        if (elapsed >= maxDurationMs) {
          transitionRafRef.current = null;
          setRuntimeSnapshot(settledSnap);
          return;
        }
        const frameOverrides = runtime.evaluateOverridesAtTime(
          elapsed,
          transitionFrameOverridesRef.current,
          { serializeTransformChannels: false },
        );
        setRuntimeSnapshot({
          ...settledSnap,
          nodeOverrides: frameOverrides,
        });
        transitionRafRef.current = requestAnimationFrame(tick);
      };
      // Emit initial frame immediately so transitions start cleanly from fromValue
      setRuntimeSnapshot({
        ...settledSnap,
        nodeOverrides: runtime.evaluateOverridesAtTime(
          0,
          transitionFrameOverridesRef.current,
          { serializeTransformChannels: false },
        ),
      });
      transitionRafRef.current = requestAnimationFrame(tick);
    },
    [cancelRuntimeTransitionPlayback],
  );

  useEffect(() => {
    cancelRuntimeTransitionPlayback();
    const nextRuntime = createPrototypeRuntime(project, {
      pageId: targetPageIdForRuntime,
      ...(targetComponentIdForRuntime ? { componentId: targetComponentIdForRuntime } : {}),
    });
    runtimeRef.current = nextRuntime;
    setRuntimeSnapshot(nextRuntime.getSnapshot());

    const unsubscribe = nextRuntime.subscribe((snapshot) => {
      if (runtimeRef.current === nextRuntime) {
        commitRuntimeSnapshotWithTransitions(nextRuntime, snapshot);
      }
    });

    return () => {
      unsubscribe();
      nextRuntime.dispose();
      if (runtimeRef.current === nextRuntime) runtimeRef.current = null;
      cancelRuntimeTransitionPlayback();
    };
  }, [
    project,
    targetPageIdForRuntime,
    targetComponentIdForRuntime,
    cancelRuntimeTransitionPlayback,
    commitRuntimeSnapshotWithTransitions,
  ]);

  useEffect(() => {
    const targetId =
      runtimeScope === 'component'
        ? targetComponentIdForRuntime
        : runtimeScope === 'page'
          ? targetPageIdForRuntime
          : undefined;
    onRuntimeSnapshotChange?.(runtimeSnapshot, runtimeScope, targetId);
  }, [runtimeSnapshot, runtimeScope, targetComponentIdForRuntime, targetPageIdForRuntime, onRuntimeSnapshotChange]);

  useEffect(() => () => {
    cancelRuntimeTransitionPlayback();
    onRuntimeSnapshotChange?.(null, 'page', undefined);
  }, [cancelRuntimeTransitionPlayback, onRuntimeSnapshotChange]);

  const handleRunMount = useCallback(() => {
    if (!runtimeRef.current) return;
    const activeRuntime = runtimeRef.current;
    const hasLiveNodes = project.logicGraphs.some((g) =>
      g.nodes.some(
        (n) => (n.type === 'network.http' || n.type === 'source.external') && n.data.executionMode === 'live',
      ),
    );
    if (hasLiveNodes) {
      void activeRuntime.mountAsync().then((snap) => {
        if (runtimeRef.current === activeRuntime) commitRuntimeSnapshotWithTransitions(activeRuntime, snap);
      });
      return;
    }
    commitRuntimeSnapshotWithTransitions(activeRuntime, activeRuntime.mount());
  }, [project.logicGraphs, commitRuntimeSnapshotWithTransitions]);

  const handleTriggerNodeEvent = useCallback(
    (targetAstNodeId: string, eventKind: LogicNodeEventKind) => {
      if (!runtimeRef.current) return;
      const activeRuntime = runtimeRef.current;
      const hasLiveNodes = project.logicGraphs.some((g) =>
        g.nodes.some(
          (n) => (n.type === 'network.http' || n.type === 'source.external') && n.data.executionMode === 'live',
        ),
      );
      if (hasLiveNodes) {
        void activeRuntime.dispatchNodeEventAsync(targetAstNodeId, eventKind).then((snap) => {
          if (runtimeRef.current === activeRuntime) commitRuntimeSnapshotWithTransitions(activeRuntime, snap);
        });
        return;
      }
      commitRuntimeSnapshotWithTransitions(activeRuntime, activeRuntime.dispatchNodeEvent(targetAstNodeId, eventKind));
    },
    [project.logicGraphs, commitRuntimeSnapshotWithTransitions],
  );

  const handleResetRuntime = useCallback(() => {
    if (!runtimeRef.current) return;
    cancelRuntimeTransitionPlayback();
    setRuntimeSnapshot(runtimeRef.current.reset());
  }, [cancelRuntimeTransitionPlayback]);

  return {
    runtimeSnapshot,
    handleRunMount,
    handleTriggerNodeEvent,
    handleResetRuntime,
  };
}
