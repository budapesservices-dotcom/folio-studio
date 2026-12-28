import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

interface UseCanvasViewportAnchorOptions {
  workspace: string;
  documentId: string;
  docWidth: number;
  zoom: number;
  pan: { x: number; y: number };
  scrollAreaRef: RefObject<HTMLDivElement>;
  svgRef: RefObject<SVGSVGElement>;
  onPanChange?: (pan: { x: number; y: number }) => void;
}

interface ViewportAnchorSnapshot {
  centerX: number;
  centerY: number;
  panX: number;
  panY: number;
  documentId: string;
  docWidth: number;
  zoom: number;
}

function readArtboardCenter(svg: SVGSVGElement): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

/**
 * Keep the visible artboard anchor stable when the editor's side panels change
 * the shared Canvas viewport geometry. This is intentionally applied to both
 * Main and Component Canvas so their independent pan states behave identically.
 */
export function useCanvasViewportAnchor({
  workspace,
  documentId,
  docWidth,
  zoom,
  pan,
  scrollAreaRef,
  svgRef,
  onPanChange,
}: UseCanvasViewportAnchorOptions): boolean {
  const panRef = useRef(pan);
  panRef.current = pan;
  const onPanChangeRef = useRef(onPanChange);
  onPanChangeRef.current = onPanChange;
  const anchorRef = useRef<ViewportAnchorSnapshot | null>(null);
  const pendingCorrectionRef = useRef<{ x: number; y: number } | null>(null);
  const [isAdjusting, setIsAdjusting] = useState(false);
  const isCanvasWorkspace = workspace === 'main' || workspace === 'component';

  // Track user-initiated camera changes mathematically. This avoids sampling an
  // in-flight CSS transform transition and keeps the anchor exact between drags.
  useLayoutEffect(() => {
    if (!isCanvasWorkspace) {
      anchorRef.current = null;
      return;
    }
    const svg = svgRef.current;
    if (!svg) return;
    const center = readArtboardCenter(svg);
    const previous = anchorRef.current;
    if (
      !previous ||
      previous.documentId !== documentId ||
      previous.docWidth !== docWidth ||
      previous.zoom !== zoom
    ) {
      pendingCorrectionRef.current = null;
      anchorRef.current = {
        centerX: center.x,
        centerY: center.y,
        panX: pan.x,
        panY: pan.y,
        documentId,
        docWidth,
        zoom,
      };
      return;
    }

    const pendingCorrection = pendingCorrectionRef.current;
    if (pendingCorrection) {
      // The pan correction is a camera adjustment owned by this hook, not a
      // user gesture. Do not fold it into the visual anchor or the next layout
      // change would apply the same offset again (progressive viewport drift).
      const ownDeltaX = pendingCorrection.x - previous.panX;
      const ownDeltaY = pendingCorrection.y - previous.panY;
      anchorRef.current = {
        ...previous,
        centerX: previous.centerX + (pan.x - previous.panX) - ownDeltaX,
        centerY: previous.centerY + (pan.y - previous.panY) - ownDeltaY,
        panX: pan.x,
        panY: pan.y,
      };
      pendingCorrectionRef.current = null;
      return;
    }

    anchorRef.current = {
      ...previous,
      centerX: previous.centerX + pan.x - previous.panX,
      centerY: previous.centerY + pan.y - previous.panY,
      panX: pan.x,
      panY: pan.y,
    };
  }, [isCanvasWorkspace, documentId, docWidth, zoom, pan.x, pan.y]);

  useLayoutEffect(() => {
    if (!isCanvasWorkspace || !onPanChangeRef.current) return;
    const scrollArea = scrollAreaRef.current;
    const svg = svgRef.current;
    if (!scrollArea || !svg) return;

    const appShell = scrollArea.closest<HTMLElement>('.app-shell');
    if (!appShell) return;

    let measureFrame = 0;
    let releaseFrame = 0;
    let settleFrame = 0;
    let disposed = false;

    const scheduleAnchorCorrection = () => {
      if (measureFrame || disposed || pendingCorrectionRef.current) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        if (disposed) return;

        const currentCenter = readArtboardCenter(svg);
        const anchor = anchorRef.current;
        if (!anchor) {
          anchorRef.current = {
            centerX: currentCenter.x,
            centerY: currentCenter.y,
            panX: panRef.current.x,
            panY: panRef.current.y,
            documentId,
            docWidth,
            zoom,
          };
          return;
        }

        const deltaX = anchor.centerX - currentCenter.x;
        const deltaY = anchor.centerY - currentCenter.y;
        if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return;

        // Skip the stage's normal easing for this single layout correction so
        // opening/closing a sidebar never looks like a camera pan animation.
        const nextPan = {
          x: panRef.current.x + deltaX,
          y: panRef.current.y + deltaY,
        };
        pendingCorrectionRef.current = nextPan;
        setIsAdjusting(true);
        onPanChangeRef.current?.(nextPan);

        if (releaseFrame) window.cancelAnimationFrame(releaseFrame);
        if (settleFrame) window.cancelAnimationFrame(settleFrame);
        releaseFrame = window.requestAnimationFrame(() => {
          releaseFrame = 0;
          settleFrame = window.requestAnimationFrame(() => {
            settleFrame = 0;
            if (!disposed) setIsAdjusting(false);
          });
        });
      });
    };

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(scheduleAnchorCorrection)
      : null;
    resizeObserver?.observe(scrollArea);

    // The shell class is the source of truth for sidebar visibility. Observe it
    // as well as the viewport dimensions to cover position-only grid changes.
    const shellObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(scheduleAnchorCorrection)
      : null;
    shellObserver?.observe(appShell, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });

    window.addEventListener('resize', scheduleAnchorCorrection);
    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      shellObserver?.disconnect();
      window.removeEventListener('resize', scheduleAnchorCorrection);
      if (measureFrame) window.cancelAnimationFrame(measureFrame);
      if (releaseFrame) window.cancelAnimationFrame(releaseFrame);
      if (settleFrame) window.cancelAnimationFrame(settleFrame);
    };
  }, [isCanvasWorkspace, documentId, docWidth, zoom, scrollAreaRef, svgRef]);

  return isAdjusting;
}
