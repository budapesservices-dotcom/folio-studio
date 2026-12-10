import { useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import type { MotionPathBinding, VectorPointType } from '../../core/document/types';
import {
  insertMotionPathPointOnSegment,
  moveMotionPathAnchor,
  moveMotionPathHandle,
  projectPointOntoMotionPath,
  removeMotionPathPoint,
  setMotionPathPointType,
} from '../../core/document/pathStudio';
import { toCanvasPoint } from './canvasHelpers';
import type { MotionPathPointSelection } from './MotionPathOverlay';
import type { MotionPathDragState } from './canvasTypes';

export interface UseCanvasMotionPathInteractionsParams {
  motionPaths?: readonly MotionPathBinding[];
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onUpdateMotionPath?: (
    binding: MotionPathBinding,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  showMorphCorrespondence?: boolean;
  onPickMorphStartVertex?: (nodeId: string, shiftDelta: number, vertexCount: number) => void;
  capturePointer: (svg: SVGSVGElement, pointerId: number) => void;
  releaseCapturedPointer: () => void;
}

export function useCanvasMotionPathInteractions({
  motionPaths,
  selectedMotionPathPoint,
  onSelectMotionPathPoint,
  onUpdateMotionPath,
  showMorphCorrespondence,
  onPickMorphStartVertex,
  capturePointer,
  releaseCapturedPointer,
}: UseCanvasMotionPathInteractionsParams) {
  const motionPathDragRef = useRef<MotionPathDragState | null>(null);

  const clearMotionPathDrag = () => {
    motionPathDragRef.current = null;
  };

  const handleMotionPathPointerDown = (
    event: JSX.TargetedPointerEvent<SVGSVGElement>,
  ): boolean => {
    // Direct Shape Morph start-vertex picker on Canvas (#1..#N badges)
    if (event.button === 0 && onPickMorphStartVertex && showMorphCorrespondence) {
      const targetEl = event.target as Element | null;
      const vertexPickEl = targetEl?.closest('[data-morph-vertex-pick]');
      if (vertexPickEl) {
        const nodeId = vertexPickEl.getAttribute('data-morph-node-id');
        const shiftDelta = Number(vertexPickEl.getAttribute('data-morph-vertex-shift'));
        const vertexCount = Number(vertexPickEl.getAttribute('data-morph-vertex-count'));
        if (nodeId && Number.isInteger(shiftDelta) && Number.isInteger(vertexCount) && vertexCount > 0) {
          onPickMorphStartVertex(nodeId, shiftDelta, vertexCount);
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }
    }

    // Direct Motion Path editing (works live even during Motion playback/scrubbing)
    if (event.button === 0 && onUpdateMotionPath && motionPaths && motionPaths.length > 0) {
      const targetEl = event.target as Element | null;
      const anchorEl = targetEl?.closest('[data-motion-path-anchor]');
      const handleEl = targetEl?.closest('[data-motion-path-handle]');
      const curveEl = targetEl?.closest('[data-motion-path-curve]');

      if (anchorEl) {
        const nodeId = anchorEl.getAttribute('data-motion-path-node-id');
        const pointIndex = Number(anchorEl.getAttribute('data-motion-path-point-index'));
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding && Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < binding.points.length) {
          onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
          motionPathDragRef.current = {
            kind: 'anchor',
            nodeId: binding.targetNodeId,
            pointIndex,
            binding,
            coalesceKey: `motion-path-anchor:${binding.id}:${Date.now()}`,
            pointerId: event.pointerId,
          };
          capturePointer(event.currentTarget, event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }

      if (handleEl) {
        const nodeId = handleEl.getAttribute('data-motion-path-node-id');
        const handleType = handleEl.getAttribute('data-motion-path-handle');
        const pointIndex = Number(handleEl.getAttribute('data-motion-path-point-index'));
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (
          binding &&
          (handleType === 'in' || handleType === 'out') &&
          Number.isInteger(pointIndex) &&
          pointIndex >= 0 &&
          pointIndex < binding.points.length
        ) {
          onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
          motionPathDragRef.current = {
            kind: handleType === 'in' ? 'handle-in' : 'handle-out',
            nodeId: binding.targetNodeId,
            pointIndex,
            binding,
            coalesceKey: `motion-path-handle:${binding.id}:${Date.now()}`,
            pointerId: event.pointerId,
          };
          capturePointer(event.currentTarget, event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }

      if (curveEl && event.altKey) {
        const nodeId = curveEl.getAttribute('data-motion-path-node-id');
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding) {
          const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
          const proj = projectPointOntoMotionPath(binding, canvasPt);
          if (proj) {
            const inserted = insertMotionPathPointOnSegment(binding, proj.segmentIndex, proj.t);
            if (inserted.insertedIndex >= 0) {
              onUpdateMotionPath(inserted.binding, { description: 'Insert motion path point' });
              onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex: inserted.insertedIndex });
            }
            event.preventDefault();
            event.stopPropagation();
            return true;
          }
        }
      }
    }

    return false;
  };

  const handleMotionPathPointerMove = (
    event: JSX.TargetedPointerEvent<SVGSVGElement>,
    svg: SVGSVGElement,
  ): boolean => {
    if (!motionPathDragRef.current || !onUpdateMotionPath) return false;
    const drag = motionPathDragRef.current;
    const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
    const next =
      drag.kind === 'anchor'
        ? moveMotionPathAnchor(drag.binding, drag.pointIndex, canvasPt.x, canvasPt.y)
        : moveMotionPathHandle(
            drag.binding,
            drag.pointIndex,
            drag.kind === 'handle-in' ? 'in' : 'out',
            canvasPt.x,
            canvasPt.y,
            event.altKey,
          );
    drag.binding = next;
    onUpdateMotionPath(next, {
      coalesceKey: drag.coalesceKey,
      description: drag.kind === 'anchor' ? 'Move motion path point' : 'Adjust motion path handle',
    });
    event.preventDefault();
    return true;
  };

  const handleMotionPathPointerEnd = (): boolean => {
    if (!motionPathDragRef.current) return false;
    motionPathDragRef.current = null;
    releaseCapturedPointer();
    return true;
  };

  const handleMotionPathDoubleClick = (
    event: JSX.TargetedMouseEvent<SVGSVGElement>,
  ): boolean => {
    if (!onUpdateMotionPath || !motionPaths || motionPaths.length === 0) return false;
    const target = event.target as Element;

    const anchorEl = target.closest('[data-motion-path-anchor]');
    if (anchorEl) {
      const nodeId = anchorEl.getAttribute('data-motion-path-node-id');
      const pointIndex = Number(anchorEl.getAttribute('data-motion-path-point-index'));
      const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
      if (binding && Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < binding.points.length) {
        const currentType = binding.points[pointIndex].pointType;
        const nextType: VectorPointType =
          currentType === 'corner' ? 'smooth' : currentType === 'smooth' ? 'symmetric' : 'corner';
        const next = setMotionPathPointType(binding, pointIndex, nextType);
        onUpdateMotionPath(next, { description: `Set motion path point to ${nextType}` });
        onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
    }

    const curveEl = target.closest('[data-motion-path-curve]');
    if (curveEl) {
      const nodeId = curveEl.getAttribute('data-motion-path-node-id');
      const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
      if (binding) {
        const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        const proj = projectPointOntoMotionPath(binding, canvasPt);
        if (proj) {
          const inserted = insertMotionPathPointOnSegment(binding, proj.segmentIndex, proj.t);
          if (inserted.insertedIndex >= 0) {
            onUpdateMotionPath(inserted.binding, { description: 'Insert motion path point' });
            onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex: inserted.insertedIndex });
          }
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }
    }

    return false;
  };

  const handleMotionPathKeyDown = (event: KeyboardEvent): boolean => {
    if (
      (event.key === 'Backspace' || event.key === 'Delete') &&
      selectedMotionPathPoint &&
      onUpdateMotionPath &&
      motionPaths &&
      motionPaths.length > 0
    ) {
      const binding = motionPaths.find((mp) => mp.targetNodeId === selectedMotionPathPoint.nodeId);
      if (binding && binding.points.length > 2) {
        const next = removeMotionPathPoint(binding, selectedMotionPathPoint.pointIndex);
        onUpdateMotionPath(next, { description: 'Remove motion path point' });
        onSelectMotionPathPoint?.({
          nodeId: binding.targetNodeId,
          pointIndex: Math.max(0, Math.min(selectedMotionPathPoint.pointIndex - 1, next.points.length - 1)),
        });
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
    }
    return false;
  };

  return {
    clearMotionPathDrag,
    handleMotionPathPointerDown,
    handleMotionPathPointerMove,
    handleMotionPathPointerEnd,
    handleMotionPathDoubleClick,
    handleMotionPathKeyDown,
  };
}
