export interface ViewportPanPoint {
  readonly x: number;
  readonly y: number;
}

export interface ViewportPanUpdate {
  readonly pan: ViewportPanPoint;
}

export interface ViewportPanFrameScheduler {
  requestFrame(callback: () => void): number;
  cancelFrame(frameId: number): void;
}

export interface ViewportPanFrameQueue {
  schedulePan(nextPan: ViewportPanPoint): void;
  flushPan(): void;
  cancelPan(): void;
  scheduleWheelPanDelta(dx: number, dy: number): void;
  cancelWheelPan(): void;
  cancelAll(): void;
}

/**
 * Coalesces high-frequency viewport input to one update per animation frame.
 * Generation checks make cancellation safe even if a host delivers an already
 * queued callback after cancelFrame has been requested.
 */
export function createViewportPanFrameQueue(
  emit: (update: ViewportPanUpdate) => void,
  getLatestPan: () => ViewportPanPoint,
  scheduler?: ViewportPanFrameScheduler,
): ViewportPanFrameQueue {
  const requestFrame = scheduler?.requestFrame ??
    (typeof requestAnimationFrame === 'function'
      ? (callback: () => void) => requestAnimationFrame(callback)
      : null);
  const cancelFrame = scheduler?.cancelFrame ??
    (typeof cancelAnimationFrame === 'function'
      ? (frameId: number) => cancelAnimationFrame(frameId)
      : null);

  let panFrameId: number | null = null;
  let pendingPan: ViewportPanPoint | null = null;
  let panGeneration = 0;

  let wheelFrameId: number | null = null;
  let pendingWheelDx = 0;
  let pendingWheelDy = 0;
  let wheelGeneration = 0;

  const cancelPan = () => {
    panGeneration += 1;
    if (panFrameId !== null) cancelFrame?.(panFrameId);
    panFrameId = null;
    pendingPan = null;
  };

  const cancelWheelPan = () => {
    wheelGeneration += 1;
    if (wheelFrameId !== null) cancelFrame?.(wheelFrameId);
    wheelFrameId = null;
    pendingWheelDx = 0;
    pendingWheelDy = 0;
  };

  const schedulePan = (nextPan: ViewportPanPoint) => {
    if (!requestFrame) {
      emit({ pan: nextPan });
      return;
    }
    pendingPan = nextPan;
    if (panFrameId !== null) return;
    const generation = panGeneration;
    panFrameId = requestFrame(() => {
      if (generation !== panGeneration) return;
      panFrameId = null;
      const queuedPan = pendingPan;
      pendingPan = null;
      if (queuedPan) emit({ pan: queuedPan });
    });
  };

  const flushPan = () => {
    const queuedPan = pendingPan;
    cancelPan();
    if (queuedPan) emit({ pan: queuedPan });
  };

  const scheduleWheelPanDelta = (dx: number, dy: number) => {
    if (!requestFrame) {
      const latest = getLatestPan();
      emit({ pan: { x: latest.x - dx, y: latest.y - dy } });
      return;
    }
    pendingWheelDx += dx;
    pendingWheelDy += dy;
    if (wheelFrameId !== null) return;
    const generation = wheelGeneration;
    wheelFrameId = requestFrame(() => {
      if (generation !== wheelGeneration) return;
      wheelFrameId = null;
      const dxTotal = pendingWheelDx;
      const dyTotal = pendingWheelDy;
      pendingWheelDx = 0;
      pendingWheelDy = 0;
      if (dxTotal !== 0 || dyTotal !== 0) {
        const latest = getLatestPan();
        emit({ pan: { x: latest.x - dxTotal, y: latest.y - dyTotal } });
      }
    });
  };

  return {
    schedulePan,
    flushPan,
    cancelPan,
    scheduleWheelPanDelta,
    cancelWheelPan,
    cancelAll: () => {
      cancelPan();
      cancelWheelPan();
    },
  };
}
