import { useRef, useState } from 'preact/hooks';
import type { FolioDocument } from '../../../core/document/types';
import {
  MAX_DOCUMENT_HEIGHT,
  MIN_PAGE_HEIGHT,
  computeFitPageHeight,
  resolveDocumentHeightMode,
  resolveDocumentMinHeight,
} from './computePageHeight';
import type { PageHeightMode, PageHeightUpdatePatch } from './types';

export interface CanvasBottomHeightBarProps {
  document: FolioDocument;
  docWidth: number;
  effectiveHeight: number;
  zoom: number;
  canvasUnitsPerPixel?: number;
  onUpdateDocumentHeight: (
    patch: PageHeightUpdatePatch,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  onCommitDocumentHeight?: () => void;
}

const HEIGHT_DRAG_COALESCE_KEY = 'canvas-bottom-height-drag';

/**
 * Bottom-edge drag handle and compact inline control bar for Main Canvas page height.
 * - In 'auto' mode: dragging adjusts `minHeight` (allowing intentional bottom whitespace
 *   while preserving automatic downward growth whenever content extends lower).
 * - In 'fixed' mode: dragging adjusts `document.height` directly.
 */
export function CanvasBottomHeightBar({
  document,
  docWidth,
  effectiveHeight,
  zoom,
  canvasUnitsPerPixel,
  onUpdateDocumentHeight,
  onCommitDocumentHeight,
}: CanvasBottomHeightBarProps) {
  const mode = resolveDocumentHeightMode(document);
  const minHeight = resolveDocumentMinHeight(document);
  const isExpanded = mode === 'auto' && effectiveHeight > minHeight;
  const [dragging, setDragging] = useState(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    startClientY: number;
    startTargetHeight: number;
    mode: PageHeightMode;
  } | null>(null);

  const unitsPerPixel =
    typeof canvasUnitsPerPixel === 'number' &&
    Number.isFinite(canvasUnitsPerPixel) &&
    canvasUnitsPerPixel > 0
      ? canvasUnitsPerPixel
      : 1 / Math.max(zoom, 0.1);

  const handleDragPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const target = event.currentTarget as HTMLElement | null;
    if (target && typeof target.setPointerCapture === 'function') {
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }

    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientY: event.clientY,
      startTargetHeight: mode === 'auto' ? Math.round(effectiveHeight) : Math.round(document.height),
      mode,
    };
    setDragging(true);
  };

  const handleDragPointerMove = (event: PointerEvent) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();

    const deltaCanvasY = (event.clientY - session.startClientY) * unitsPerPixel;
    const rawNext = Math.round(session.startTargetHeight + deltaCanvasY);
    const clamped = Math.max(MIN_PAGE_HEIGHT, Math.min(MAX_DOCUMENT_HEIGHT, rawNext));

    if (session.mode === 'auto') {
      onUpdateDocumentHeight(
        { minHeight: clamped },
        { coalesceKey: HEIGHT_DRAG_COALESCE_KEY, description: 'Resize page min height' },
      );
    } else {
      onUpdateDocumentHeight(
        { height: clamped },
        { coalesceKey: HEIGHT_DRAG_COALESCE_KEY, description: 'Resize page height' },
      );
    }
  };

  const finishDrag = (event: PointerEvent) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.stopPropagation();

    const target = event.currentTarget as HTMLElement | null;
    if (target && typeof target.releasePointerCapture === 'function') {
      try {
        if (target.hasPointerCapture?.(event.pointerId)) {
          target.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
    }

    dragSessionRef.current = null;
    setDragging(false);
    onCommitDocumentHeight?.();
  };

  const handleDragKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 50 : 10;
    const delta = event.key === 'ArrowDown' ? step : -step;
    const base = mode === 'auto' ? Math.round(minHeight) : Math.round(document.height);
    const clamped = Math.max(MIN_PAGE_HEIGHT, Math.min(MAX_DOCUMENT_HEIGHT, base + delta));
    if (mode === 'auto') {
      onUpdateDocumentHeight({ minHeight: clamped }, { description: 'Resize page min height' });
    } else {
      onUpdateDocumentHeight({ height: clamped }, { description: 'Resize page height' });
    }
    onCommitDocumentHeight?.();
  };

  const handleSetMode = (nextMode: PageHeightMode) => {
    if (nextMode === mode) return;
    if (nextMode === 'auto') {
      onUpdateDocumentHeight(
        { heightMode: 'auto', minHeight: Math.round(minHeight) },
        { description: 'Enable auto page height' },
      );
    } else {
      const lockedHeight = Math.max(
        MIN_PAGE_HEIGHT,
        Math.min(MAX_DOCUMENT_HEIGHT, Math.round(effectiveHeight)),
      );
      onUpdateDocumentHeight(
        { heightMode: 'fixed', height: lockedHeight },
        { description: 'Switch to fixed page height' },
      );
    }
  };

  const handleFitHeight = () => {
    const fitted = computeFitPageHeight(document, {
      nodesOverride: document.nodes,
      docWidthOverride: docWidth,
    });
    if (mode === 'auto') {
      onUpdateDocumentHeight(
        { minHeight: fitted },
        { description: 'Fit page min height to content' },
      );
    } else {
      onUpdateDocumentHeight(
        { height: fitted },
        { description: 'Fit page height to content' },
      );
    }
  };

  const currentControlHeight = mode === 'auto' ? Math.round(minHeight) : Math.round(document.height);

  return (
    <div
      class={`canvas-bottom-height-bar${dragging ? ' is-dragging' : ''}`}
      data-testid="canvas-bottom-height-bar"
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        class="canvas-bottom-height-handle"
        data-testid="canvas-bottom-height-handle"
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-valuemin={MIN_PAGE_HEIGHT}
        aria-valuemax={MAX_DOCUMENT_HEIGHT}
        aria-valuenow={currentControlHeight}
        aria-label={mode === 'auto' ? 'Drag to adjust minimum page height' : 'Drag to adjust page height'}
        title={
          mode === 'auto'
            ? 'Drag to adjust minimum height (page still auto-grows for lower content)'
            : 'Drag to adjust fixed page height'
        }
        onPointerDown={handleDragPointerDown}
        onPointerMove={handleDragPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleDragKeyDown}
      >
        <span class="canvas-bottom-height-grip" aria-hidden="true" />
      </div>

      <div class="canvas-bottom-height-controls">
        <span class="canvas-bottom-height-readout" data-testid="canvas-height-readout">
          {Math.round(effectiveHeight)}px
          {isExpanded && (
            <span class="canvas-bottom-height-min-hint"> (min {Math.round(minHeight)})</span>
          )}
        </span>

        <div class="canvas-height-mode-toggle" role="group" aria-label="Page height mode">
          <button
            type="button"
            class={`canvas-height-mode-btn${mode === 'auto' ? ' active' : ''}`}
            data-testid="canvas-height-mode-auto"
            aria-pressed={mode === 'auto'}
            onClick={() => handleSetMode('auto')}
            title="Auto-grow page height downward to fit content"
          >
            Auto
          </button>
          <button
            type="button"
            class={`canvas-height-mode-btn${mode === 'fixed' ? ' active' : ''}`}
            data-testid="canvas-height-mode-fixed"
            aria-pressed={mode === 'fixed'}
            onClick={() => handleSetMode('fixed')}
            title="Keep page height fixed"
          >
            Fixed
          </button>
        </div>

        <button
          type="button"
          class="canvas-height-fit-btn"
          data-testid="canvas-height-fit"
          onClick={handleFitHeight}
          title={mode === 'auto' ? 'Fit min height to current content' : 'Fit page height to current content'}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
