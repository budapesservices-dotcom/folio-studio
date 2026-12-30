import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX, RefObject } from 'preact';
import type { CanvasToolSession } from './tools/types';
import type { PanSession } from './canvasTypes';
import { createViewportPanFrameQueue } from './viewportPanFrameQueue';

const PAN_INTERACTIVE_TARGET_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [contenteditable="true"], [data-window-no-drag]';

export interface ViewportPanPoint {
  readonly x: number;
  readonly y: number;
}

export function computePanForViewportZoom(
  pan: ViewportPanPoint,
  anchor: ViewportPanPoint,
  zoomRatio: number,
): ViewportPanPoint {
  const ratio = Number.isFinite(zoomRatio) && zoomRatio > 0 ? zoomRatio : 1;
  return {
    x: anchor.x - (anchor.x - pan.x) * ratio,
    y: anchor.y - (anchor.y - pan.y) * ratio,
  };
}

export function normalizeCanvasWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  viewportHeight: number,
): ViewportPanPoint {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? viewportHeight : 1;
  return { x: deltaX * unit * 0.55, y: deltaY * unit * 0.55 };
}

export function shouldStartCanvasViewportPan(
  event: Pick<PointerEvent, 'button' | 'ctrlKey' | 'shiftKey' | 'target'>,
  spaceHeld: boolean,
  toolSessionActive: boolean,
): boolean {
  const target = event.target as Element | null;
  if (typeof target?.closest === 'function' && target.closest(PAN_INTERACTIVE_TARGET_SELECTOR)) {
    return false;
  }
  if (event.button === 1 && event.ctrlKey && event.shiftKey) return true;
  return event.button === 1 || (event.button === 0 && spaceHeld && !toolSessionActive);
}

export interface UseCanvasViewportPanZoomParams {
  /** Optional SVG measurement target. Navigation works without a rendered SVG. */
  svgRef?: RefObject<SVGSVGElement> | null;
  effectiveDocWidth?: number;
  zoom: number;
  pan: { x: number; y: number };
  spaceHeld: boolean;
  toolSessionRef?: RefObject<CanvasToolSession | null>;
  emitViewportUpdateRef: RefObject<(update: { pan?: { x: number; y: number }; zoom?: number }) => void>;
  /** Main Canvas is center-origin; spatial graph worlds are top-left-origin. */
  panOrigin?: 'center' | 'top-left';
}

export function useCanvasViewportPanZoom({
  svgRef,
  effectiveDocWidth = 1,
  zoom,
  pan,
  spaceHeld,
  toolSessionRef,
  emitViewportUpdateRef,
  panOrigin = 'center',
}: UseCanvasViewportPanZoomParams) {
  const panRef = useRef<PanSession | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [renderedSvgWidth, setRenderedSvgWidth] = useState<number>(0);

  const latestPanRef = useRef(pan);
  latestPanRef.current = pan;

  // A single queue owns both pointer-pan and wheel-pan frames so every cancel
  // path can invalidate the scheduled callbacks before restoring the viewport.
  const panFrameQueueRef = useRef<ReturnType<typeof createViewportPanFrameQueue> | null>(null);
  if (!panFrameQueueRef.current) {
    panFrameQueueRef.current = createViewportPanFrameQueue(
      (update) => emitViewportUpdateRef.current?.(update),
      () => latestPanRef.current,
    );
  }
  const panFrameQueue = panFrameQueueRef.current;

  useEffect(() => () => panFrameQueue.cancelAll(), [panFrameQueue]);

  useEffect(() => {
    const svg = svgRef?.current;
    if (!svg) return;

    let rafId: number | null = null;
    let disposed = false;

    const commitWidth = () => {
      if (disposed) return;
      const measured = svg.getBoundingClientRect().width;
      if (!Number.isFinite(measured) || measured <= 0) return;
      const rounded = Math.round(measured * 2) / 2;
      setRenderedSvgWidth((prev) => (Math.abs(prev - rounded) >= 0.5 ? rounded : prev));
    };

    const scheduleWidthUpdate = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame !== 'function') {
        commitWidth();
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commitWidth();
      });
    };

    commitWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        scheduleWidthUpdate();
      });
      observer.observe(svg);
      return () => {
        disposed = true;
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        observer.disconnect();
      };
    }

    window.addEventListener('resize', scheduleWidthUpdate);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('resize', scheduleWidthUpdate);
    };
  }, [effectiveDocWidth, zoom]);

  const rawCanvasUnitsPerPixel = renderedSvgWidth > 10
    ? effectiveDocWidth / renderedSvgWidth
    : 1 / Math.max(0.05, zoom);
  const canvasUnitsPerPixel = Math.min(20, Math.max(0.05, rawCanvasUnitsPerPixel));
  const invZoom = canvasUnitsPerPixel;

  const flushPendingPan = () => {
    panFrameQueue.flushPan();
  };

  const schedulePanUpdate = (nextPan: { x: number; y: number }) => {
    panFrameQueue.schedulePan(nextPan);
  };

  const scheduleWheelPanDelta = (dx: number, dy: number) => {
    panFrameQueue.scheduleWheelPanDelta(dx, dy);
  };

  const handleWheel = (event: JSX.TargetedWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const { x: deltaX, y: deltaY } = normalizeCanvasWheelDelta(
      event.deltaX,
      event.deltaY,
      event.deltaMode,
      event.currentTarget.clientHeight,
    );

    if (event.ctrlKey || event.metaKey) {
      const direction = deltaY > 0 ? -1 : 1;
      const nextZoom = Math.min(8, Math.max(0.1, Number((zoom * (direction > 0 ? 1.1 : 1 / 1.1)).toFixed(3))));
      if (nextZoom === zoom) return;

      const rect = event.currentTarget.getBoundingClientRect();
      const pointerX = event.clientX - rect.left - (panOrigin === 'center' ? rect.width / 2 : 0);
      const pointerY = event.clientY - rect.top - (panOrigin === 'center' ? rect.height / 2 : 0);
      const ratio = nextZoom / zoom;
      emitViewportUpdateRef.current?.({
        pan: computePanForViewportZoom(pan, { x: pointerX, y: pointerY }, ratio),
        zoom: nextZoom,
      });
      return;
    }

    if (event.shiftKey) {
      const delta = deltaX !== 0 ? deltaX : deltaY;
      scheduleWheelPanDelta(delta, 0);
      return;
    }

    scheduleWheelPanDelta(0, deltaY);
  };

  const shouldStartPan = (event: JSX.TargetedPointerEvent<HTMLDivElement>) =>
    shouldStartCanvasViewportPan(event, spaceHeld, Boolean(toolSessionRef?.current));

  const handlePanPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    // Native Canvas controls and workspace overlays are allowed to receive their
    // own pointer/click sequence even while Space-pan is held. Without this
    // guard, the scroll viewport can capture the pointer on pointerdown and
    // retarget pointerup/click away from the interactive control.
    if (!shouldStartPan(event)) return;

    if (event.button === 1 && event.ctrlKey && event.shiftKey) {
      event.preventDefault();
      panFrameQueue.cancelAll();
      panRef.current = null;
      setIsPanning(false);
      emitViewportUpdateRef.current?.({ pan: { x: 0, y: 0 }, zoom: 1 });
      return;
    }

    const isMiddleDrag = event.button === 1;
    const isSpaceDrag = event.button === 0 && spaceHeld && !toolSessionRef?.current;
    if (!isMiddleDrag && !isSpaceDrag) return;

    event.preventDefault();
    panRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPan: pan,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture may fail if the browser cancels the initiating pointer.
    }
    setIsPanning(true);
  };

  const handlePanPointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    schedulePanUpdate({
      x: session.startPan.x + event.clientX - session.startClientX,
      y: session.startPan.y + event.clientY - session.startClientY,
    });
    event.preventDefault();
  };

  const finishPan = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    flushPendingPan();
    panRef.current = null;
    setIsPanning(false);
    event.preventDefault();
  };

  const cancelPan = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    panFrameQueue.cancelAll();
    emitViewportUpdateRef.current?.({ pan: session.startPan });
    panRef.current = null;
    setIsPanning(false);
    event.preventDefault();
  };

  const resetPanSession = () => {
    panFrameQueue.cancelAll();
    panRef.current = null;
    setIsPanning(false);
  };

  const revertPanOnEscape = (): boolean => {
    const session = panRef.current;
    if (!session) return false;
    panFrameQueue.cancelAll();
    emitViewportUpdateRef.current?.({ pan: session.startPan });
    panRef.current = null;
    setIsPanning(false);
    return true;
  };

  return {
    isPanning,
    renderedSvgWidth,
    canvasUnitsPerPixel,
    invZoom,
    handleWheel,
    handlePanPointerDown,
    handlePanPointerMove,
    finishPan,
    cancelPan,
    resetPanSession,
    revertPanOnEscape,
    shouldStartPan,
  };
}
