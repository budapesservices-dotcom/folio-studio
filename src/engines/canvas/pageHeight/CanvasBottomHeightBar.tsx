import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { MIN_PAGE_HEIGHT_FLOOR } from './computePageHeight';
import type { PageHeightMode, PageHeightUpdatePatch } from './types';

const MAX_DRAG_PAGE_HEIGHT = 8192;

export interface CanvasBottomHeightBarProps {
  readonly mode: PageHeightMode;
  readonly effectiveHeight: number;
  readonly minHeight: number;
  readonly fixedHeight: number;
  readonly contentFitHeight: number;
  readonly canvasUnitsPerPixel: number;
  readonly onUpdatePageHeight: (patch: PageHeightUpdatePatch) => void;
  readonly onCommitPageHeight?: () => void;
}

/**
 * Bottom-edge drag handle and compact inline page-height bar rendered directly
 * beneath the main artboard frame.
 * - Dragging in 'auto' mode updates `minHeight` (respecting intentional bottom whitespace).
 * - Dragging in 'fixed' mode updates `document.height` directly.
 * - Inline controls toggle Auto / Fixed and trigger 1-click Fit height.
 */
export function CanvasBottomHeightBar({
  mode,
  effectiveHeight,
  minHeight,
  fixedHeight,
  contentFitHeight,
  canvasUnitsPerPixel,
  onUpdatePageHeight,
  onCommitPageHeight,
}: CanvasBottomHeightBarProps) {
  const [isDraggingHandle, setIsDraggingHandle] = useState(false);
  const [dragHeightPreview, setDragHeightPreview] = useState<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    cleanupRef.current?.();
  }, []);

  const clampTargetHeight = (raw: number): number =>
    Math.max(MIN_PAGE_HEIGHT_FLOOR, Math.min(MAX_DRAG_PAGE_HEIGHT, Math.round(raw)));

  const handleDragPointerDown = useCallback(
    (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const startClientY = event.clientY;
      const startHeight = mode === 'auto' ? minHeight : fixedHeight;
      const unitsPerPx = Number.isFinite(canvasUnitsPerPixel) && canvasUnitsPerPixel > 0
        ? canvasUnitsPerPixel
        : 1;
      const coalesceKey = `canvas-bottom-height-drag:${mode}`;

      setIsDraggingHandle(true);
      setDragHeightPreview(startHeight);

      const handleMove = (moveEvent: PointerEvent) => {
        const deltaY = (moveEvent.clientY - startClientY) * unitsPerPx;
        const nextHeight = clampTargetHeight(startHeight + deltaY);
        setDragHeightPreview(nextHeight);
        if (mode === 'auto') {
          onUpdatePageHeight({
            heightMode: 'auto',
            minHeight: nextHeight,
            coalesceKey,
          });
        } else {
          onUpdatePageHeight({
            height: nextHeight,
            coalesceKey,
          });
        }
      };

      const finishDrag = () => {
        setIsDraggingHandle(false);
        setDragHeightPreview(null);
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        cleanupRef.current = null;
        onCommitPageHeight?.();
      };

      cleanupRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    },
    [mode, minHeight, fixedHeight, canvasUnitsPerPixel, onUpdatePageHeight, onCommitPageHeight],
  );

  const handleDragKeyDown = useCallback(
    (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 50 : 10;
      const delta = event.key === 'ArrowDown' ? step : -step;
      const base = mode === 'auto' ? minHeight : fixedHeight;
      const nextHeight = clampTargetHeight(base + delta);
      if (mode === 'auto') {
        onUpdatePageHeight({ heightMode: 'auto', minHeight: nextHeight });
      } else {
        onUpdatePageHeight({ height: nextHeight });
      }
      onCommitPageHeight?.();
    },
    [mode, minHeight, fixedHeight, onUpdatePageHeight, onCommitPageHeight],
  );

  const handleToggleMode = (nextMode: PageHeightMode) => {
    if (nextMode === mode) return;
    if (nextMode === 'auto') {
      onUpdatePageHeight({
        heightMode: 'auto',
        minHeight: clampTargetHeight(minHeight || fixedHeight),
      });
    } else {
      onUpdatePageHeight({
        heightMode: 'fixed',
        height: clampTargetHeight(effectiveHeight),
      });
    }
    onCommitPageHeight?.();
  };

  const handleFitHeight = () => {
    const target = clampTargetHeight(contentFitHeight);
    if (mode === 'auto') {
      onUpdatePageHeight({
        heightMode: 'auto',
        minHeight: target,
      });
    } else {
      onUpdatePageHeight({
        heightMode: 'fixed',
        height: target,
      });
    }
    onCommitPageHeight?.();
  };

  const displayedMin = dragHeightPreview !== null && mode === 'auto' ? dragHeightPreview : minHeight;
  const displayedHeight =
    dragHeightPreview !== null && mode === 'fixed' ? dragHeightPreview : effectiveHeight;
  const showAutoFloorNote = mode === 'auto' && displayedHeight > displayedMin;

  return (
    <div
      class={`canvas-bottom-height-wrap${isDraggingHandle ? ' is-dragging' : ''}`}
      data-testid="canvas-bottom-height-bar"
      data-height-mode={mode}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        class="canvas-bottom-height-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label={mode === 'auto' ? 'Resize minimum page height' : 'Resize fixed page height'}
        aria-valuemin={MIN_PAGE_HEIGHT_FLOOR}
        aria-valuemax={MAX_DRAG_PAGE_HEIGHT}
        aria-valuenow={mode === 'auto' ? displayedMin : displayedHeight}
        tabIndex={0}
        data-testid="canvas-bottom-height-handle"
        title={
          mode === 'auto'
            ? 'Drag to adjust minimum viewport height (auto-grows when content extends lower)'
            : 'Drag to resize fixed page height'
        }
        onPointerDown={handleDragPointerDown}
        onKeyDown={handleDragKeyDown}
      >
        <span class="canvas-bottom-height-grip" aria-hidden="true" />
      </div>

      <div class="canvas-bottom-height-bar">
        <span class="canvas-bottom-height-readout" data-testid="canvas-bottom-height-readout">
          <strong>{Math.round(displayedHeight)}px</strong>
          {showAutoFloorNote && (
            <span class="canvas-bottom-height-floor">min {Math.round(displayedMin)}px</span>
          )}
        </span>

        <div class="canvas-height-mode-toggle" role="group" aria-label="Page height mode">
          <button
            type="button"
            class={`canvas-height-mode-btn${mode === 'auto' ? ' is-active' : ''}`}
            data-testid="canvas-height-mode-auto"
            aria-pressed={mode === 'auto'}
            title="Smart Auto-Grow page height downward with content"
            onClick={() => handleToggleMode('auto')}
          >
            Auto
          </button>
          <button
            type="button"
            class={`canvas-height-mode-btn${mode === 'fixed' ? ' is-active' : ''}`}
            data-testid="canvas-height-mode-fixed"
            aria-pressed={mode === 'fixed'}
            title="Use fixed page height"
            onClick={() => handleToggleMode('fixed')}
          >
            Fixed
          </button>
        </div>

        <button
          type="button"
          class="canvas-height-fit-btn"
          data-testid="canvas-height-fit-btn"
          title={
            mode === 'auto'
              ? `Fit minimum height to content (${Math.round(contentFitHeight)}px)`
              : `Fit fixed page height to content (${Math.round(contentFitHeight)}px)`
          }
          onClick={handleFitHeight}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
