/**
 * Headless PrototypeRuntime lifecycle and smooth Set Layer transition playback hook
 * for NodeLogicWorkspace.
 */

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { FolioDocument, FolioProject } from '../../core/document/types';
import {
  getCanvasAnimationFrameScopeKey,
  publishCanvasAnimationFrame,
} from '../../engines/canvas/animationFrameBridge';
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

const DIRECT_NODE_LOGIC_FRAME_PROPERTIES = new Set([
  'transformChannels',
  'transformOrigin',
  'fill',
  'stroke',
  'opacity',
  'transitions',
]);

function canPublishNodeLogicFrame(
  overrides: Readonly<Record<string, PrototypeNodeOverride>>,
): boolean {
  for (const targetId in overrides) {
    if (!Object.prototype.hasOwnProperty.call(overrides, targetId)) continue;
    const override = overrides[targetId];
    // Raw/advanced CSS transforms and other unsupported channels retain the Preact fallback.
    if (override.transform !== undefined && override.transformChannels === undefined) return false;
    for (const property in override) {
      if (!Object.prototype.hasOwnProperty.call(override, property)) continue;
      if (!DIRECT_NODE_LOGIC_FRAME_PROPERTIES.has(property)) return false;
    }
  }
  return true;
}

export function useNodeLogicRuntime({
  project,
  runtimeScope,
  targetPageIdForRuntime,
  targetComponentIdForRuntime,
  onRuntimeSnapshotChange,
}: UseNodeLogicRuntimeArgs): UseNodeLogicRuntimeResult {
  const runtimeRef = useRef<PrototypeRuntime | null>(null);
  const runtimeCanvasDocument: FolioDocument | undefined = runtimeScope === 'component'
    ? project.components.find((component) => component.id === targetComponentIdForRuntime)?.document
    : project.pages.find((page) => page.id === targetPageIdForRuntime)?.document;
  const runtimeCanvasFrameScopeKey = runtimeCanvasDocument
    ? getCanvasAnimationFrameScopeKey(runtimeScope === 'component' ? 'component' : 'main', runtimeCanvasDocument.id)
    : null;
  const publishNodeLogicFrame = useCallback((
    nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => {
    if (!runtimeCanvasFrameScopeKey || !runtimeCanvasDocument) return;
    publishCanvasAnimationFrame(
      runtimeCanvasFrameScopeKey,
      'node-logic',
      nodeOverrides === null
        ? null
        : {
            document: runtimeCanvasDocument,
            rigs: null,
            animationTimeMs: 0,
            nodeOverrides,
            nodeLogicActive: true,
          },
    );
  }, [runtimeCanvasFrameScopeKey, runtimeCanvasDocument]);

  const transitionFrameOverridesRef = useRef<Record<string, PrototypeNodeOverride>>({});
  const transitionRafRef = useRef<number | null>(null);
  const nodeLogicClearRafRef = useRef<number | null>(null);
  const [runtimeSnapshot, setRuntimeSnapshot] = useState<PrototypeRuntimeSnapshot | null>(null);

  const cancelRuntimeTransitionPlayback = useCallback(() => {
    if (transitionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(transitionRafRef.current);
    }
    transitionRafRef.current = null;
    if (nodeLogicClearRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(nodeLogicClearRafRef.current);
    }
    nodeLogicClearRafRef.current = null;
  }, []);

  const commitRuntimeSnapshotWithTransitions = useCallback(
    (runtime: PrototypeRuntime, settledSnap: PrototypeRuntimeSnapshot) => {
      cancelRuntimeTransitionPlayback();
      const maxDurationMs = runtime.getMaxTransitionDurationMs();
      if (maxDurationMs <= 0 || typeof requestAnimationFrame !== 'function') {
        publishNodeLogicFrame(null);
        setRuntimeSnapshot(settledSnap);
        return;
      }

      const initialOverrides = runtime.evaluateOverridesAtTime(
        0,
        transitionFrameOverridesRef.current,
        { serializeTransformChannels: false },
      );
      let useImperativeFrames = canPublishNodeLogicFrame(initialOverrides);
      if (useImperativeFrames) publishNodeLogicFrame(initialOverrides);
      else publishNodeLogicFrame(null);

      // Preact updates once at transition start; supported frames are then patched
      // through the Canvas bridge until the settled snapshot is committed.
      setRuntimeSnapshot({ ...settledSnap, nodeOverrides: initialOverrides });

      let startTime: number | null = null;
      const tick = (ts: number) => {
        if (runtimeRef.current !== runtime) {
          transitionRafRef.current = null;
          return;
        }
        const now = typeof ts === 'number' ? ts : Date.now();
        if (startTime === null) startTime = now;
        const elapsed = Math.max(0, now - startTime);
        const frameOverrides = runtime.evaluateOverridesAtTime(
          Math.min(elapsed, maxDurationMs),
          transitionFrameOverridesRef.current,
          { serializeTransformChannels: false },
        );

        if (useImperativeFrames && canPublishNodeLogicFrame(frameOverrides)) {
          publishNodeLogicFrame(frameOverrides);
        } else {
          if (useImperativeFrames) publishNodeLogicFrame(null);
          useImperativeFrames = false;
          setRuntimeSnapshot({ ...settledSnap, nodeOverrides: frameOverrides });
        }

        if (elapsed >= maxDurationMs) {
          transitionRafRef.current = null;
          if (useImperativeFrames) {
            publishNodeLogicFrame(frameOverrides);
            // Clear after the final snapshot has had a frame to reach Canvas props.
            nodeLogicClearRafRef.current = requestAnimationFrame(() => {
              nodeLogicClearRafRef.current = null;
              publishNodeLogicFrame(null);
            });
          }
          setRuntimeSnapshot(settledSnap);
          return;
        }
        transitionRafRef.current = requestAnimationFrame(tick);
      };
      transitionRafRef.current = requestAnimationFrame(tick);
    },
    [cancelRuntimeTransitionPlayback, publishNodeLogicFrame],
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
      publishNodeLogicFrame(null);
    };
  }, [
    project,
    targetPageIdForRuntime,
    targetComponentIdForRuntime,
    cancelRuntimeTransitionPlayback,
    commitRuntimeSnapshotWithTransitions,
    publishNodeLogicFrame,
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
    publishNodeLogicFrame(null);
    onRuntimeSnapshotChange?.(null, 'page', undefined);
  }, [cancelRuntimeTransitionPlayback, publishNodeLogicFrame, onRuntimeSnapshotChange]);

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
    publishNodeLogicFrame(null);
    setRuntimeSnapshot(runtimeRef.current.reset());
  }, [cancelRuntimeTransitionPlayback, publishNodeLogicFrame]);

  return {
    runtimeSnapshot,
    handleRunMount,
    handleTriggerNodeEvent,
    handleResetRuntime,
  };
}
