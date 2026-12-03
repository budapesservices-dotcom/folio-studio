import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX, RefObject } from 'preact';
import type { CanvasToolSession } from './tools/types';
import type { PanSession } from './canvasTypes';

export interface UseCanvasViewportPanZoomParams {
  svgRef: RefObject<SVGSVGElement>;
  effectiveDocWidth: number;
  zoom: number;
  pan: { x: number; y: number };
  spaceHeld: boolean;
  toolSessionRef: RefObject<CanvasToolSession | null>;
  emitViewportUpdateRef: RefObject<(update: { pan?: { x: number; y: number }; zoom?: number }) => void>;
}

export function useCanvasViewportPanZoom({
  svgRef,
  effectiveDocWidth,
  zoom,
  pan,
  spaceHeld,
  toolSessionRef,
  emitViewportUpdateRef,
}: UseCanvasViewportPanZoomParams) {
  const panRef = useRef<PanSession | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [renderedSvgWidth, setRenderedSvgWidth] = useState<number>(0);

  // High-frequency pan/wheel RAF coalescing refs (120Hz–240Hz input protection)
  const panRafRef = useRef<number | null>(null);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
  const wheelPanRafRef = useRef<number | null>(null);
  const pendingWheelDeltaRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const latestPanRef = useRef(pan);
  latestPanRef.current = pan;

  const cancelPendingPanFrames = () => {
    if (typeof cancelAnimationFrame === 'function') {
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current);
      if (wheelPanRafRef.current !== null) cancelAnimationFrame(wheelPanRafRef.current);
    }
    panRafRef.current = null;
    pendingPanRef.current = null;
    wheelPanRafRef.current = null;
    pendingWheelDeltaRef.current = { dx: 0, dy: 0 };
  };

  useEffect(() => () => cancelPendingPanFrames(), []);

  useEffect(() => {
    const svg = svgRef.current;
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
    if (panRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    const nextPan = pendingPanRef.current;
    pendingPanRef.current = null;
    if (nextPan) {
      emitViewportUpdateRef.current?.({ pan: nextPan });
    }
  };

  const schedulePanUpdate = (nextPan: { x: number; y: number }) => {
    if (typeof requestAnimationFrame !== 'function') {
      emitViewportUpdateRef.current?.({ pan: nextPan });
      return;
    }
    pendingPanRef.current = nextPan;
    if (panRafRef.current !== null) return;
    panRafRef.current = requestAnimationFrame(() => {
      panRafRef.current = null;
      const queued = pendingPanRef.current;
      pendingPanRef.current = null;
      if (queued) emitViewportUpdateRef.current?.({ pan: queued });
    });
  };

  const scheduleWheelPanDelta = (dx: number, dy: number) => {
    if (typeof requestAnimationFrame !== 'function') {
      emitViewportUpdateRef.current?.({ pan: { x: latestPanRef.current.x - dx, y: latestPanRef.current.y - dy } });
      return;
    }
    pendingWheelDeltaRef.current.dx += dx;
    pendingWheelDeltaRef.current.dy += dy;
    if (wheelPanRafRef.current !== null) return;
    wheelPanRafRef.current = requestAnimationFrame(() => {
      wheelPanRafRef.current = null;
      const { dx: accumX, dy: accumY } = pendingWheelDeltaRef.current;
      pendingWheelDeltaRef.current = { dx: 0, dy: 0 };
      if (accumX !== 0 || accumY !== 0) {
        emitViewportUpdateRef.current?.({
          pan: {
            x: latestPanRef.current.x - accumX,
            y: latestPanRef.current.y - accumY,
          },
        });
      }
    });
  };

  const handleWheel = (event: JSX.TargetedWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1;
    const deltaX = event.deltaX * unit * 0.55;
    const deltaY = event.deltaY * unit * 0.55;

    if (event.ctrlKey || event.metaKey) {
      const direction = deltaY > 0 ? -1 : 1;
      const nextZoom = Math.min(8, Math.max(0.15, Number((zoom * (direction > 0 ? 1.1 : 1 / 1.1)).toFixed(3))));
      if (nextZoom === zoom) return;

      const rect = event.currentTarget.getBoundingClientRect();
      const pointerX = event.clientX - rect.left - rect.width / 2;
      const pointerY = event.clientY - rect.top - rect.height / 2;
      const ratio = nextZoom / zoom;
      emitViewportUpdateRef.current?.({
        pan: {
          x: pointerX - (pointerX - pan.x) * ratio,
          y: pointerY - (pointerY - pan.y) * ratio,
        },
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

  const handlePanPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (event.button === 1 && event.ctrlKey && event.shiftKey) {
      event.preventDefault();
      panRef.current = null;
      setIsPanning(false);
      emitViewportUpdateRef.current?.({ pan: { x: 0, y: 0 }, zoom: 1 });
      return;
    }

    const isMiddleDrag = event.button === 1;
    const isSpaceDrag = event.button === 0 && spaceHeld && !toolSessionRef.current;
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
    if (panRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    pendingPanRef.current = null;
    emitViewportUpdateRef.current?.({ pan: session.startPan });
    panRef.current = null;
    setIsPanning(false);
    event.preventDefault();
  };

  const resetPanSession = () => {
    panRef.current = null;
    setIsPanning(false);
  };

  const revertPanOnEscape = (): boolean => {
    if (!panRef.current) return false;
    emitViewportUpdateRef.current?.({ pan: panRef.current.startPan });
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
  };
}
