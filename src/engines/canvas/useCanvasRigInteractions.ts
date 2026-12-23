import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { BonePose } from '../../core/document/types';
import { toCanvasPoint } from './canvasHelpers';
import type { CanvasRigEditorProps, DraftCreateBonePreview } from './BoneCanvasOverlay';
import type { RigFkScratchBuffer } from '../rig/fkEvaluator';
import type { BonePoseDragMode } from '../rig/rigAuthoring';

type CanvasRigRuntime = {
  readonly authoring: typeof import('../rig/rigAuthoring');
  readonly fk: typeof import('../rig/fkEvaluator');
  readonly ik: typeof import('../rig/ikSolver');
};

let cachedCanvasRigRuntime: CanvasRigRuntime | null = null;
let canvasRigRuntimePromise: Promise<CanvasRigRuntime> | null = null;

function preloadCanvasRigRuntime(): Promise<CanvasRigRuntime> {
  if (cachedCanvasRigRuntime) return Promise.resolve(cachedCanvasRigRuntime);
  if (!canvasRigRuntimePromise) {
    canvasRigRuntimePromise = Promise.all([
      import('../rig/rigAuthoring'),
      import('../rig/fkEvaluator'),
      import('../rig/ikSolver'),
    ]).then(([authoring, fk, ik]) => {
      const runtime = { authoring, fk, ik };
      cachedCanvasRigRuntime = runtime;
      return runtime;
    }).catch((error: unknown) => {
      canvasRigRuntimePromise = null;
      throw error;
    });
  }
  return canvasRigRuntimePromise;
}
/** Preloads the optional interaction runtime before a rig tool becomes interactive. */
export function preloadCanvasRigInteractionsRuntime(): Promise<void> {
  return preloadCanvasRigRuntime().then(() => undefined);
}

import { isAnimationCanvasToolId, type CanvasToolId } from './tools/types';
import type { RigDragState } from './canvasTypes';

type RigPointerHitResolver = (point: { x: number; y: number }) => string | null;

interface BufferedRigPointerEvent {
  currentTarget: SVGSVGElement;
  target: EventTarget | null;
  pointerId: number;
  button: number;
  clientX: number;
  clientY: number;
}

interface PendingRigPointerSequence {
  toolId: CanvasToolId;
  documentId: string;
  pointerId: number;
  down: BufferedRigPointerEvent;
  move: BufferedRigPointerEvent | null;
  up: BufferedRigPointerEvent | null;
  resolveShapeAwareHitNodeId: RigPointerHitResolver;
}

function bufferRigPointerEvent(
  event: JSX.TargetedPointerEvent<SVGSVGElement>,
  currentTarget: SVGSVGElement = event.currentTarget,
): BufferedRigPointerEvent {
  return {
    currentTarget,
    target: event.target,
    pointerId: event.pointerId,
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
  };
}

function restoreRigPointerEvent(
  snapshot: BufferedRigPointerEvent,
): JSX.TargetedPointerEvent<SVGSVGElement> {
  return {
    currentTarget: snapshot.currentTarget,
    target: snapshot.target,
    pointerId: snapshot.pointerId,
    button: snapshot.button,
    clientX: snapshot.clientX,
    clientY: snapshot.clientY,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as JSX.TargetedPointerEvent<SVGSVGElement>;
}

export interface UseCanvasRigInteractionsParams {
  rigEditor: CanvasRigEditorProps | undefined;
  toolId: CanvasToolId;
  documentId: string;
  onSelectionChange?: (nodeIds: string[]) => void;
  capturePointer: (svg: SVGSVGElement, pointerId: number) => void;
  releaseCapturedPointer: () => void;
}

function cloneRigPoseSnapshot(
  poses: Record<string, BonePose> | undefined,
): Record<string, BonePose> {
  const snapshot: Record<string, BonePose> = {};
  if (!poses) return snapshot;
  for (const [boneId, pose] of Object.entries(poses)) {
    if (pose) snapshot[boneId] = { ...pose };
  }
  return snapshot;
}

export function useCanvasRigInteractions({
  rigEditor,
  toolId,
  documentId,
  onSelectionChange,
  capturePointer,
  releaseCapturedPointer,
}: UseCanvasRigInteractionsParams) {
  const rigDragRef = useRef<RigDragState | null>(null);
  const rigEditorRef = useRef(rigEditor);
  rigEditorRef.current = rigEditor;
  const toolIdRef = useRef(toolId);
  toolIdRef.current = toolId;
  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;
  const pendingRigPointerRef = useRef<PendingRigPointerSequence | null>(null);
  const replayPendingRigPointerRef = useRef<(() => void) | null>(null);
  const replayingPendingRigPointerRef = useRef(false);
  const ikScratchRef = useRef<RigFkScratchBuffer | null>(null);
  const rigRuntimeRef = useRef<CanvasRigRuntime | null>(cachedCanvasRigRuntime);
  useEffect(() => {
    if (!rigEditor?.active && !(rigEditor?.rigs.length)) return;
    let cancelled = false;
    void preloadCanvasRigRuntime()
      .then((runtime) => {
        if (cancelled) return;
        rigRuntimeRef.current = runtime;
        replayPendingRigPointerRef.current?.();
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        rigEditorRef.current?.onNotice?.(
          error instanceof Error ? error.message : 'Rig interaction runtime could not be loaded.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [rigEditor?.active, rigEditor?.rigs.length]);
  const [draftCreateBone, setDraftCreateBone] = useState<DraftCreateBonePreview | null>(null);
  const [hoveredBoneId, setHoveredBoneId] = useState<string | null>(null);
  const [hoveredRigNodeId, setHoveredRigNodeId] = useState<string | null>(null);

  const rollbackActiveRigDrag = (
    expectedPointerId?: number,
    mismatchContext?: { toolId: CanvasToolId; documentId: string },
  ): boolean => {
    const drag = rigDragRef.current;
    if (!drag) return false;
    if (expectedPointerId !== undefined && drag.pointerId !== expectedPointerId) {
      return false;
    }
    if (
      mismatchContext &&
      drag.toolId === mismatchContext.toolId &&
      drag.documentId === mismatchContext.documentId
    ) {
      return false;
    }
    rigDragRef.current = null;
    setDraftCreateBone(null);
    releaseCapturedPointer();
    if (drag.kind === 'ik-target') {
      const editor = rigEditorRef.current;
      if (editor?.onUpdateLiveRigPose) {
        editor.onUpdateLiveRigPose(drag.rigId, cloneRigPoseSnapshot(drag.basePoses));
      } else if (editor) {
        const rig = editor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          for (const bone of rig.bones) {
            const prevPose = drag.basePoses[bone.id];
            editor.onUpdateLiveBonePose(
              drag.rigId,
              bone.id,
              prevPose ? { ...prevPose } : {},
            );
          }
        }
      }
      editor?.onUpdateIkFeedback?.(null);
    }
    return true;
  };

  useLayoutEffect(() => {
    if (!rigEditor?.active) {
      rollbackActiveRigDrag();
    }
  }, [rigEditor?.active]);

  useLayoutEffect(() => () => {
    pendingRigPointerRef.current = null;
    rollbackActiveRigDrag();
  }, []);

  useLayoutEffect(() => {
    const pending = pendingRigPointerRef.current;
    if (
      pending &&
      (pending.toolId !== toolId || pending.documentId !== documentId || !rigEditor?.active)
    ) {
      pendingRigPointerRef.current = null;
    }
  }, [toolId, documentId, rigEditor?.active]);

  const hasActiveRigDrag = () => Boolean(rigDragRef.current);

  const clearRigHover = () => {
    setHoveredBoneId((prev) => (prev === null ? prev : null));
    setHoveredRigNodeId((prev) => (prev === null ? prev : null));
  };

  const handleRigPointerDown = (
    event: JSX.TargetedPointerEvent<SVGSVGElement>,
    resolveShapeAwareHitNodeId: (point: { x: number; y: number }) => string | null,
  ): boolean => {
    const activeRigEditor = rigEditorRef.current;
    const eventSvg = event.currentTarget as SVGSVGElement | null;
    const renderedToolId = eventSvg && typeof eventSvg.getAttribute === 'function'
      ? eventSvg.getAttribute('data-tool') as CanvasToolId | null
      : null;
    const activeToolId = renderedToolId ?? toolIdRef.current;
    // Native Visual Bone & Rig Editor interaction handling (Animation / Rig Mode)
    // Intercepts all Animation tools so design geometry is never accidentally mutated.
    if (event.button !== 0 || !activeRigEditor?.active || !isAnimationCanvasToolId(activeToolId)) {
      return false;
    }
    const runtime = rigRuntimeRef.current;
    if (!runtime) {
      const existingPending = pendingRigPointerRef.current;
      if (!existingPending || existingPending.pointerId !== event.pointerId) {
        pendingRigPointerRef.current = {
          toolId: activeToolId,
          documentId,
          pointerId: event.pointerId,
          down: bufferRigPointerEvent(event),
          move: null,
          up: null,
          resolveShapeAwareHitNodeId,
        };
        // Capture immediately: pointermove/up must keep reaching this SVG while
        // the optional runtime chunk is still loading.
        capturePointer(event.currentTarget, event.pointerId);
      }
      void preloadCanvasRigRuntime()
        .then((loaded) => {
          rigRuntimeRef.current = loaded;
          replayPendingRigPointerRef.current?.();
        })
        .catch((error: unknown) => {
          pendingRigPointerRef.current = null;
          rigEditorRef.current?.onNotice?.(
            error instanceof Error ? error.message : 'Rig interaction runtime could not be loaded.',
          );
        });
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    const targetEl = event.target as Element | null;
    const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
    const handleEl = targetEl?.closest('[data-bone-handle]');
    const bodyEl = targetEl?.closest('[data-bone-body]');
    const handleKind = handleEl?.getAttribute('data-bone-handle') ?? null;
    const hitRigId =
      handleEl?.getAttribute('data-rig-id') ??
      bodyEl?.getAttribute('data-rig-id') ??
      null;
    const hitBoneId =
      handleEl?.getAttribute('data-bone-id') ??
      bodyEl?.getAttribute('data-bone-id') ??
      null;

    const captureRigPointer = () => {
      // A pending sequence already captured its pointer before the lazy import began.
      // Keep that capture rather than trying to capture a pointer a second time.
      if (replayingPendingRigPointerRef.current) return;
      capturePointer(event.currentTarget, event.pointerId);
    };

    if (activeToolId === 'bone-create') {
      const parentRigId = hitRigId ?? activeRigEditor.selectedRigId;
      const parentBoneId = hitBoneId ?? activeRigEditor.selectedBoneId;
      rigDragRef.current = {
        kind: 'create',
        start: canvasPt,
        rigId: parentRigId,
        parentBoneId,
        pointerId: event.pointerId,
        toolId: activeToolId,
        documentId,
      };
      setDraftCreateBone({ start: canvasPt, end: canvasPt, parentBoneId });
      captureRigPointer();
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-anchor') {
      if (handleKind === 'root-anchor' && hitRigId) {
        const hitRig = activeRigEditor.rigs.find((entry) => entry.id === hitRigId);
        activeRigEditor.onSelectBone(
          hitRigId,
          activeRigEditor.selectedRigId === hitRigId
            ? activeRigEditor.selectedBoneId
            : (hitRig?.rootBoneId ?? null),
        );
        rigDragRef.current = {
          kind: 'edit-root-anchor',
          rigId: hitRigId,
          startPoint: canvasPt,
          moved: false,
          coalesceKey: `rig-root-anchor:${hitRigId}:${Date.now()}`,
          pointerId: event.pointerId,
          toolId: activeToolId,
          documentId,
        };
        captureRigPointer();
      } else if (hitRigId && hitBoneId) {
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
      } else if (activeRigEditor.selectedRigId) {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === activeRigEditor.selectedRigId);
        if (rig) {
          activeRigEditor.onUpdateRig(
            runtime.authoring.updateRigRootAnchor(rig, canvasPt),
            `Move root anchor for "${rig.name}"`,
          );
        }
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-edit') {
      if (handleKind === 'root-anchor' && hitRigId) {
        rigDragRef.current = {
          kind: 'edit-root-anchor',
          rigId: hitRigId,
          startPoint: canvasPt,
          moved: false,
          coalesceKey: `rig-root-anchor:${hitRigId}:${Date.now()}`,
          pointerId: event.pointerId,
          toolId: activeToolId,
          documentId,
        };
        captureRigPointer();
      } else if (
        (handleKind === 'tail' || handleKind === 'rotate' || handleKind === 'head') &&
        hitRigId &&
        hitBoneId
      ) {
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
        rigDragRef.current = {
          kind:
            handleKind === 'tail'
              ? 'edit-tail'
              : handleKind === 'rotate'
                ? 'edit-rotate'
                : 'edit-head',
          rigId: hitRigId,
          boneId: hitBoneId,
          coalesceKey: `rig-edit-${handleKind}:${hitRigId}:${hitBoneId}:${Date.now()}`,
          pointerId: event.pointerId,
          toolId: activeToolId,
          documentId,
        };
        captureRigPointer();
      } else if (hitRigId && hitBoneId) {
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
        rigDragRef.current = {
          kind: 'edit-head',
          rigId: hitRigId,
          boneId: hitBoneId,
          coalesceKey: `rig-edit-head:${hitRigId}:${hitBoneId}:${Date.now()}`,
          pointerId: event.pointerId,
          toolId: activeToolId,
          documentId,
        };
        captureRigPointer();
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-pose') {
      if (hitRigId && hitBoneId) {
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
        const rig = activeRigEditor.rigs.find((entry) => entry.id === hitRigId);
        const bone = rig?.bones.find((entry) => entry.id === hitBoneId);
        if (bone) {
          if (bone.joint.type === 'fixed' && handleKind !== 'tail') {
            activeRigEditor.onNotice?.(`"${bone.name}" uses a Fixed joint and inherits parent motion only.`);
          } else {
            const dragMode: BonePoseDragMode =
              handleKind === 'tail'
                ? 'stretch'
                : handleKind === 'rotate'
                  ? 'rotate'
                  : handleKind === 'head'
                    ? 'translate'
                    : bone.joint.type === 'slider' || bone.joint.type === 'free'
                      ? 'translate'
                      : 'rotate';
            rigDragRef.current = {
              kind: 'pose',
              rigId: hitRigId,
              boneId: hitBoneId,
              mode: dragMode,
              startPoint: canvasPt,
              initialPose: activeRigEditor.activePosesByRigId[hitRigId]?.[hitBoneId],
              pointerId: event.pointerId,
              toolId: activeToolId,
              documentId,
            };
            captureRigPointer();
          }
        }
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-ik') {
      const solveAndApplyIk = (
        rigId: string,
        endEffectorBoneId: string,
        targetPoint: { x: number; y: number },
        basePoses: Record<string, BonePose>,
      ) => {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === rigId);
        if (!rig) return false;
        if (!ikScratchRef.current || ikScratchRef.current.capacity < rig.bones.length) {
          ikScratchRef.current = runtime.fk.createRigFkScratchBuffer(Math.max(16, rig.bones.length));
        }
        const result = runtime.ik.solveRigIk(rig, {
          endEffectorBoneId,
          target: targetPoint,
          initialPoses: basePoses,
          scratch: ikScratchRef.current,
        });
        if (!result.valid) {
          activeRigEditor.onNotice?.(result.diagnostics[0]?.message ?? 'Unable to solve IK for this rig.');
          return false;
        }
        if (activeRigEditor.onUpdateLiveRigPose) {
          activeRigEditor.onUpdateLiveRigPose(rig.id, result.poses);
        } else {
          for (const boneId of result.chainBoneIds) {
            const pose = result.poses[boneId];
            if (pose) activeRigEditor.onUpdateLiveBonePose(rig.id, boneId, pose);
          }
        }
        activeRigEditor.onUpdateIkFeedback?.({
          rigId: rig.id,
          endEffectorBoneId,
          target: result.target,
          status: result.status,
          errorPx: result.errorPx,
          iterations: result.iterations,
          chainBoneIds: result.chainBoneIds,
          clampedBoneIds: result.clampedBoneIds,
        });
        return true;
      };

      if (handleKind === 'ik-target' && hitRigId && hitBoneId) {
        rollbackActiveRigDrag();
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
        const basePoses = cloneRigPoseSnapshot(activeRigEditor.activePosesByRigId[hitRigId]);
        rigDragRef.current = {
          kind: 'ik-target',
          rigId: hitRigId,
          endEffectorBoneId: hitBoneId,
          basePoses,
          pointerId: event.pointerId,
          toolId: activeToolId,
          documentId,
        };
        captureRigPointer();
      } else if (
        hitRigId &&
        hitBoneId &&
        (hitRigId !== activeRigEditor.selectedRigId || hitBoneId !== activeRigEditor.selectedBoneId)
      ) {
        rollbackActiveRigDrag();
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
        activeRigEditor.onUpdateIkFeedback?.(null);
      } else if (activeRigEditor.selectedRigId && activeRigEditor.selectedBoneId) {
        rollbackActiveRigDrag();
        const rigId = activeRigEditor.selectedRigId;
        const endEffectorBoneId = activeRigEditor.selectedBoneId;
        const basePoses = cloneRigPoseSnapshot(activeRigEditor.activePosesByRigId[rigId]);
        if (solveAndApplyIk(rigId, endEffectorBoneId, canvasPt, basePoses)) {
          rigDragRef.current = {
            kind: 'ik-target',
            rigId,
            endEffectorBoneId,
            basePoses,
            pointerId: event.pointerId,
            toolId: activeToolId,
            documentId,
          };
          captureRigPointer();
        }
      } else {
        activeRigEditor.onNotice?.('Select a bone in a valid rig to use IK.');
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-joint') {
      if (hitRigId && hitBoneId) {
        activeRigEditor.onCycleBoneJoint(hitRigId, hitBoneId);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-reparent') {
      if (hitRigId && hitBoneId) {
        activeRigEditor.onReparentBoneClick(hitRigId, hitBoneId);
      } else if (activeRigEditor.selectedRigId && activeRigEditor.reparentSourceBoneId) {
        activeRigEditor.onReparentBoneClick(activeRigEditor.selectedRigId, null);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    const domHitNodeId =
      targetEl?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null;

    if (activeToolId === 'bone-bind') {
      const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
      if (hitNodeId) {
        activeRigEditor.onBindNodeToSelectedBone(hitNodeId);
      } else if (hitRigId && hitBoneId) {
        activeRigEditor.onSelectBone(hitRigId, hitBoneId);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    if (activeToolId === 'bone-unbind') {
      const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
      const isHitNodeBound = Boolean(
        hitNodeId &&
          activeRigEditor.rigs.some((rig) =>
            rig.bindings.some((binding) => binding.targetNodeId === hitNodeId),
          ),
      );
      if (hitNodeId && isHitNodeBound) {
        activeRigEditor.onUnbindNodeOrBone({ nodeId: hitNodeId });
      } else if (hitRigId && hitBoneId) {
        activeRigEditor.onUnbindNodeOrBone({ rigId: hitRigId, boneId: hitBoneId });
      } else if (hitNodeId) {
        activeRigEditor.onUnbindNodeOrBone({ nodeId: hitNodeId });
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // Default animation tool: 'bone-select'
    if (hitRigId && hitBoneId) {
      activeRigEditor.onSelectBone(hitRigId, hitBoneId);
    } else if (handleKind === 'root-anchor' && hitRigId) {
      const hitRig = activeRigEditor.rigs.find((entry) => entry.id === hitRigId);
      activeRigEditor.onSelectBone(hitRigId, hitRig?.rootBoneId ?? null);
    } else {
      const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
      if (hitNodeId) {
        onSelectionChange?.([hitNodeId]);
      } else {
        activeRigEditor.onSelectBone(activeRigEditor.selectedRigId, null);
      }
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const handleRigPointerMove = (
    event: JSX.TargetedPointerEvent<SVGSVGElement>,
    svg: SVGSVGElement,
    pointerId: number,
    resolveShapeAwareHitNodeId: (point: { x: number; y: number }) => string | null,
  ): boolean => {
    const activeRigEditor = rigEditorRef.current;
    const activeToolId = toolIdRef.current;
    const pending = pendingRigPointerRef.current;
    if (pending && pending.pointerId === pointerId) {
      pending.move = bufferRigPointerEvent(event, svg);
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (rigDragRef.current && activeRigEditor?.active) {
      const runtime = rigRuntimeRef.current;
      if (!runtime) return true;
      const drag = rigDragRef.current;
      if (drag.pointerId !== pointerId) {
        return true;
      }
      const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
      if (drag.kind === 'create') {
        setDraftCreateBone({ start: drag.start, end: canvasPt, parentBoneId: drag.parentBoneId });
      } else if (drag.kind === 'edit-root-anchor') {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          if (Math.hypot(canvasPt.x - drag.startPoint.x, canvasPt.y - drag.startPoint.y) > 2) {
            drag.moved = true;
          }
          if (drag.moved) {
            activeRigEditor.onUpdateRig(
              runtime.authoring.updateRigRootAnchor(rig, canvasPt),
              `Move root anchor for "${rig.name}"`,
              drag.coalesceKey,
            );
          }
        }
      } else if (
        drag.kind === 'edit-tail' ||
        drag.kind === 'edit-rotate' ||
        drag.kind === 'edit-head'
      ) {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          const nextRig =
            drag.kind === 'edit-tail'
              ? runtime.authoring.updateBoneFromEndpointDrag(rig, drag.boneId, canvasPt)
              : drag.kind === 'edit-rotate'
                ? runtime.authoring.updateBoneFromRotationDrag(rig, drag.boneId, canvasPt)
                : runtime.authoring.updateBoneFromHeadDrag(rig, drag.boneId, canvasPt);
          activeRigEditor.onUpdateRig(
            nextRig,
            drag.kind === 'edit-tail'
              ? 'Resize & orient bone'
              : drag.kind === 'edit-rotate'
                ? 'Rotate rest bone'
                : 'Move rest bone head',
            drag.coalesceKey,
          );
        }
      } else if (drag.kind === 'pose') {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          const rigPoses = activeRigEditor.activePosesByRigId[rig.id];
          const evaluatedRig =
            activeRigEditor.evaluatedRigs?.results.find((entry) => entry.rigId === rig.id) ??
            runtime.fk.evaluateRigFk(rig, rigPoses);
          const nextPose = runtime.authoring.computeLiveBonePoseFromDrag(
            rig,
            evaluatedRig,
            drag.boneId,
            drag.mode,
            canvasPt,
            drag.startPoint,
            drag.initialPose,
          );
          if (nextPose) {
            activeRigEditor.onUpdateLiveBonePose(rig.id, drag.boneId, nextPose);
          }
        }
      } else if (drag.kind === 'ik-target') {
        const rig = activeRigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          if (!ikScratchRef.current || ikScratchRef.current.capacity < rig.bones.length) {
            ikScratchRef.current = runtime.fk.createRigFkScratchBuffer(Math.max(16, rig.bones.length));
          }
          const currentPoses = activeRigEditor.activePosesByRigId[rig.id] ?? drag.basePoses;
          const result = runtime.ik.solveRigIk(rig, {
            endEffectorBoneId: drag.endEffectorBoneId,
            target: canvasPt,
            initialPoses: currentPoses,
            scratch: ikScratchRef.current,
          });
          if (result.valid) {
            if (activeRigEditor.onUpdateLiveRigPose) {
              activeRigEditor.onUpdateLiveRigPose(rig.id, result.poses);
            } else {
              for (const boneId of result.chainBoneIds) {
                const pose = result.poses[boneId];
                if (pose) activeRigEditor.onUpdateLiveBonePose(rig.id, boneId, pose);
              }
            }
            activeRigEditor.onUpdateIkFeedback?.({
              rigId: rig.id,
              endEffectorBoneId: drag.endEffectorBoneId,
              target: result.target,
              status: result.status,
              errorPx: result.errorPx,
              iterations: result.iterations,
              chainBoneIds: result.chainBoneIds,
              clampedBoneIds: result.clampedBoneIds,
            });
          }
        }
      }
      event.preventDefault();
      return true;
    }

    if (activeRigEditor?.active && isAnimationCanvasToolId(activeToolId)) {
      const targetEl = event.target as Element | null;
      const bodyOrHandle = targetEl?.closest('[data-bone-id]');
      const nextHoveredBoneId = bodyOrHandle?.getAttribute('data-bone-id') ?? null;
      setHoveredBoneId((prev) => (prev === nextHoveredBoneId ? prev : nextHoveredBoneId));
      if (activeToolId === 'bone-bind' || activeToolId === 'bone-unbind') {
        const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
        const hitNodeId = resolveShapeAwareHitNodeId(canvasPt);
        setHoveredRigNodeId((prev) => (prev === hitNodeId ? prev : hitNodeId));
      } else {
        setHoveredRigNodeId((prev) => (prev === null ? prev : null));
      }
      return true;
    }

    return false;
  };

  const handleRigPointerUp = (event: JSX.TargetedPointerEvent<SVGSVGElement>): boolean => {
    const activeRigEditor = rigEditorRef.current;
    const activeToolId = toolIdRef.current;
    const pending = pendingRigPointerRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      pending.up = bufferRigPointerEvent(event);
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (!rigDragRef.current) return false;
    const drag = rigDragRef.current;
    if (drag.pointerId !== event.pointerId) return true;
    rigDragRef.current = null;
    releaseCapturedPointer();
    if (drag.kind === 'create' && activeRigEditor?.active) {
      const endPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
      setDraftCreateBone(null);
      activeRigEditor.onCreateBoneFromDrag(drag.start, endPt, {
        rigId: drag.rigId,
        parentBoneId: drag.parentBoneId,
      });
    } else if (drag.kind === 'edit-root-anchor' && activeRigEditor?.active) {
      if (!drag.moved && activeToolId === 'bone-anchor') {
        activeRigEditor.onToggleRootAnchorPinned(drag.rigId);
      } else if (drag.moved) {
        activeRigEditor.onCommitRigEdit?.();
      }
    } else if (
      drag.kind === 'edit-tail' ||
      drag.kind === 'edit-rotate' ||
      drag.kind === 'edit-head'
    ) {
      activeRigEditor?.onCommitRigEdit?.();
    }
    return true;
  };

  const handleRigPointerCancel = (event: JSX.TargetedPointerEvent<SVGSVGElement>): boolean => {
    const pending = pendingRigPointerRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      pendingRigPointerRef.current = null;
      return true;
    }
    return rollbackActiveRigDrag(event.pointerId);
  };

  const handleRigLostPointerCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const pending = pendingRigPointerRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      // Pointer capture is implicitly released after pointerup. Preserve that queued
      // sequence until the runtime loads so replay can finish the drag transaction.
      if (pending.up) return;
      pendingRigPointerRef.current = null;
      return;
    }
    // Normal pointerup clears rigDragRef BEFORE releasing pointer capture;
    // any still-active rig drag here indicates unexpected capture loss and must roll back.
    rollbackActiveRigDrag(event.pointerId);
  };

  replayPendingRigPointerRef.current = () => {
    const pending = pendingRigPointerRef.current;
    if (!pending || !rigRuntimeRef.current) return;
    pendingRigPointerRef.current = null;
    if (
      pending.toolId !== toolIdRef.current ||
      pending.documentId !== documentIdRef.current ||
      !rigEditorRef.current?.active
    ) return;

    replayingPendingRigPointerRef.current = true;
    try {
      handleRigPointerDown(restoreRigPointerEvent(pending.down), pending.resolveShapeAwareHitNodeId);
      if (pending.move) {
        handleRigPointerMove(
          restoreRigPointerEvent(pending.move),
          pending.down.currentTarget,
          pending.pointerId,
          pending.resolveShapeAwareHitNodeId,
        );
      }
      if (pending.up) {
        handleRigPointerUp(restoreRigPointerEvent(pending.up));
      }
    } finally {
      replayingPendingRigPointerRef.current = false;
    }
  };

  return {
    draftCreateBone,
    hoveredBoneId,
    hoveredRigNodeId,
    hasActiveRigDrag,
    rollbackActiveRigDrag,
    clearRigHover,
    handleRigPointerDown,
    handleRigPointerMove,
    handleRigPointerUp,
    handleRigPointerCancel,
    handleRigLostPointerCapture,
  };
}
