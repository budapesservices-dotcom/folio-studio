import type { Point2D } from './clipChain';

const DEFAULT_INITIAL_CAPACITY_POINTS = 64;
const MAX_WINDOW_POINTS = 32;

/**
 * Growable flat `Float64Array` coordinate buffer for Lasso Selection.
 * Stores interleaved `[x0, y0, x1, y1, ...]` with amortized O(1) capacity
 * doubling — zero point-object allocations and zero array copies per append.
 * 100% runtime-only (never serialized to `.flop` v2).
 */
export interface LassoBuffer {
  xy: Float64Array;
  count: number;
  capacity: number;
  revision: number;
}

export function createLassoBuffer(initialCapacityPoints = DEFAULT_INITIAL_CAPACITY_POINTS): LassoBuffer {
  const cap = Math.max(8, initialCapacityPoints);
  return {
    xy: new Float64Array(cap * 2),
    count: 0,
    capacity: cap,
    revision: 0,
  };
}

export function appendLassoPoint(buffer: LassoBuffer, x: number, y: number): void {
  if (buffer.count >= buffer.capacity) {
    const nextCapacity = buffer.capacity * 2;
    const nextXy = new Float64Array(nextCapacity * 2);
    nextXy.set(buffer.xy);
    buffer.xy = nextXy;
    buffer.capacity = nextCapacity;
  }
  const idx = buffer.count * 2;
  buffer.xy[idx] = x;
  buffer.xy[idx + 1] = y;
  buffer.count += 1;
  buffer.revision += 1;
}

export function extractLassoPoints(buffer: LassoBuffer): Point2D[] {
  const out = new Array<Point2D>(buffer.count);
  const xy = buffer.xy;
  for (let i = 0; i < buffer.count; i += 1) {
    out[i] = { x: xy[i * 2], y: xy[i * 2 + 1] };
  }
  return out;
}

/**
 * Squared distance from point `(px, py)` to the CLOSED segment `(ax, ay)-(bx, by)`.
 * Using the closed segment (clamped `t in [0, 1]`) instead of an infinite line
 * ensures 180-degree reversals never collapse the turnaround apex.
 */
function distToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-24) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

export type LassoDecimatorPushResult = 'rejected' | 'buffered' | 'emitted';

export interface BoundedWindowLassoDecimator {
  readonly eps: number;
  readonly minStep: number;
  readonly buffer: LassoBuffer;
  getLastPoint(): Point2D;
  /** Incrementally formats committed buffer points + live tip into an SVG `points` attribute string without allocating `Point2D[]`. */
  formatPreviewSvgPoints(): string;
  push(x: number, y: number): LassoDecimatorPushResult;
  finish(upX: number, upY: number): void;
}

export function formatLassoPreviewSvgPoints(decimator: BoundedWindowLassoDecimator): string {
  return decimator.formatPreviewSvgPoints();
}

export function extractLassoPreviewPoints(decimator: BoundedWindowLassoDecimator): Point2D[] {
  const pts = extractLassoPoints(decimator.buffer);
  const last = decimator.getLastPoint();
  if (pts.length === 0) {
    pts.push(last);
    return pts;
  }
  const tail = pts[pts.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > 1e-12) {
    pts.push(last);
  }
  return pts;
}

/**
 * Returns `true` when the active tool/session is Lasso Selection so the canvas
 * hot-path skips unnecessary per-move `spatialIndex.queryPoint()` + `hitTestStack()`.
 */
export function shouldSkipShapeAwareHitTest(
  toolId: string,
  sessionKind: string | undefined,
): boolean {
  return toolId === 'lasso-selection' || sessionKind === 'lasso-selection';
}

/**
 * Safely extracts coalesced pointer events with feature detection and fallback
 * to `[event]` when `getCoalescedEvents` is unavailable or returns an empty array.
 */
export function resolveCoalescedPointerEvents<
  T extends { getCoalescedEvents?: () => T[] },
>(event: T): T[] {
  if (typeof event.getCoalescedEvents === 'function') {
    const coalesced = event.getCoalescedEvents();
    if (Array.isArray(coalesced) && coalesced.length > 0) {
      return coalesced;
    }
  }
  return [event];
}

/**
 * Bounded-Window 32-point Lasso input decimator using a fixed `Float64Array(64)`
 * scratch window (0 object allocations in hot-path, 0 trigonometry).
 *
 * MANDATORY INVARIANTS:
 * 1. `minStep` is ALWAYS measured against `(lastX, lastY)` (the last ACCEPTED
 *    point, NEVER the previous raw sample). When a sample is rejected because
 *    distance < `minStep`, `(lastX, lastY)` does NOT move -> cumulative drift
 *    is impossible.
 * 2. When a new sample `p` passes `minStep`, EVERY point `q` in the active
 *    window (`0 .. winCount - 1`) is checked via `distToSegmentSq(q, anchor, p) > eps^2`
 *    (closed segment distance -> immune to 180-degree reversals).
 * 3. If `winCount === 32` OR any window point violates `eps`: emit `(lastX, lastY)`
 *    to `buffer`, shift `anchor = (lastX, lastY)`, reset `winCount = 0`, then
 *    insert `p` into the window and update `last = p`.
 * 4. `finish(upX, upY)`: bypass `minStep`, run the segment check against `up`,
 *    emit `(lastX, lastY)` if needed, then emit `(upX, upY)` if distinct from
 *    the last buffer point so the closing chord departs from exact `pointerup`.
 */
export function createBoundedWindowLassoDecimator(
  buffer: LassoBuffer,
  startX: number,
  startY: number,
  canvasUnitsPerPixel: number,
): BoundedWindowLassoDecimator {
  const safeUnitsPerPx = Number.isFinite(canvasUnitsPerPixel) && canvasUnitsPerPixel > 0
    ? canvasUnitsPerPixel
    : 1;
  const eps = Math.max(0.4, 1.25 * safeUnitsPerPx);
  const epsSq = eps * eps;
  const minStep = 0.5 * eps;
  const minStepSq = minStep * minStep;

  // Fixed flat scratch window for up to 32 points (64 floats), 0 heap allocs per push
  const win = new Float64Array(MAX_WINDOW_POINTS * 2);
  let winCount = 0;

  let anchorX = startX;
  let anchorY = startY;
  let lastX = startX;
  let lastY = startY;

  let committedSvgPoints = '';
  let formattedCount = 0;

  appendLassoPoint(buffer, startX, startY);

  const violatesWindow = (px: number, py: number): boolean => {
    for (let i = 0; i < winCount; i += 1) {
      const qx = win[i * 2];
      const qy = win[i * 2 + 1];
      if (distToSegmentSq(qx, qy, anchorX, anchorY, px, py) > epsSq) {
        return true;
      }
    }
    return false;
  };

  return {
    eps,
    minStep,
    buffer,
    getLastPoint(): Point2D {
      return { x: lastX, y: lastY };
    },
    formatPreviewSvgPoints(): string {
      const bufCount = buffer.count;
      const xy = buffer.xy;
      if (formattedCount > bufCount) {
        committedSvgPoints = '';
        formattedCount = 0;
      }
      if (formattedCount < bufCount) {
        let chunk = '';
        for (let i = formattedCount; i < bufCount; i += 1) {
          const pair = `${xy[i * 2]},${xy[i * 2 + 1]}`;
          chunk = chunk.length === 0 ? pair : `${chunk} ${pair}`;
        }
        committedSvgPoints =
          committedSvgPoints.length === 0 ? chunk : `${committedSvgPoints} ${chunk}`;
        formattedCount = bufCount;
      }
      if (bufCount === 0) {
        return `${lastX},${lastY}`;
      }
      const tailX = xy[(bufCount - 1) * 2];
      const tailY = xy[(bufCount - 1) * 2 + 1];
      if (Math.hypot(lastX - tailX, lastY - tailY) > 1e-12) {
        return `${committedSvgPoints} ${lastX},${lastY}`;
      }
      return committedSvgPoints;
    },
    push(x: number, y: number): LassoDecimatorPushResult {
      const dx = x - lastX;
      const dy = y - lastY;
      // Invariant 1: measure minStep strictly against last ACCEPTED point
      if (dx * dx + dy * dy < minStepSq) {
        return 'rejected';
      }

      let emitted = false;
      // Invariants 2 & 3: flush last accepted point on window overflow or eps violation
      if (winCount >= MAX_WINDOW_POINTS || violatesWindow(x, y)) {
        if (lastX !== anchorX || lastY !== anchorY) {
          appendLassoPoint(buffer, lastX, lastY);
          anchorX = lastX;
          anchorY = lastY;
          emitted = true;
        }
        winCount = 0;
      }

      win[winCount * 2] = x;
      win[winCount * 2 + 1] = y;
      winCount += 1;
      lastX = x;
      lastY = y;
      return emitted ? 'emitted' : 'buffered';
    },
    finish(upX: number, upY: number): void {
      // Invariant 4: bypass minStep; flush pending last point if needed, then emit exact up
      if (winCount > 0 && violatesWindow(upX, upY)) {
        if (lastX !== anchorX || lastY !== anchorY) {
          appendLassoPoint(buffer, lastX, lastY);
          anchorX = lastX;
          anchorY = lastY;
        }
        winCount = 0;
      } else if (lastX !== anchorX || lastY !== anchorY) {
        // If upX/upY is distinct from lastX/lastY and last was accepted, check if last should be kept
        const dUpLast = Math.hypot(upX - lastX, upY - lastY);
        if (dUpLast > 1e-12 && distToSegmentSq(lastX, lastY, anchorX, anchorY, upX, upY) > epsSq) {
          appendLassoPoint(buffer, lastX, lastY);
          anchorX = lastX;
          anchorY = lastY;
        }
      }

      const bufCount = buffer.count;
      const tailX = bufCount > 0 ? buffer.xy[(bufCount - 1) * 2] : NaN;
      const tailY = bufCount > 0 ? buffer.xy[(bufCount - 1) * 2 + 1] : NaN;
      if (Math.hypot(upX - tailX, upY - tailY) > 1e-12) {
        appendLassoPoint(buffer, upX, upY);
      }
      anchorX = upX;
      anchorY = upY;
      lastX = upX;
      lastY = upY;
      winCount = 0;
    },
  };
}
