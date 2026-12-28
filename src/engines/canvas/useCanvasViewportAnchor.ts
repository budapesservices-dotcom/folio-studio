import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

interface UseCanvasViewportAnchorOptions {
  workspace: string;
  documentId: string;
  docWidth: number;
  docHeight: number;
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
  docHeight: number;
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
  docHeight,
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
      previous.docHeight !== docHeight ||
      previous.zoom !== zoom
    ) {
      anchorRef.current = {
        centerX: center.x,
        centerY: center.y,
        panX: pan.x,
        panY: pan.y,
        documentId,
        docWidth,
        docHeight,
        zoom,
      };
      return;
    }

    anchorRef.current = {
      ...previous,
      centerX: previous.centerX + pan.x - previous.panX,
      centerY: previous.centerY + pan.y - previous.panY,
      panX: pan.x,
      panY: pan.y,
    };
  }, [isCanvasWorkspace, documentId, docWidth, docHeight, zoom, pan.x, pan.y]);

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
      if (measureFrame || disposed) return;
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
            docHeight,
            zoom,
          };
          return;
        }

        const deltaX = anchor.centerX - currentCenter.x;
        const deltaY = anchor.centerY - currentCenter.y;
        if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return;

        // Skip the stage's normal easing for this single layout correction so
        // opening/closing a sidebar never looks like a camera pan animation.
        setIsAdjusting(true);
        onPanChangeRef.current?.({
          x: panRef.current.x + deltaX,
          y: panRef.current.y + deltaY,
        });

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
  }, [isCanvasWorkspace, documentId, docWidth, docHeight, zoom, scrollAreaRef, svgRef]);

  return isAdjusting;
}
