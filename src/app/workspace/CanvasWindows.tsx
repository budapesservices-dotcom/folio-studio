import { NumericInput } from './NumericInput';
import { createPortal, lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AssetReference, BreakpointId, ComponentDefinition, DesignNode, DesignTokenCollection, FolioDocument, FolioProject, MotionPathBinding } from '../../core/document/types';
import type { RefObject } from 'preact';
import type { InstanceRigPoseMap } from '../../engines/canvas/artwork';
import type { MotionPathSpacingDot } from '../../core/document/pathStudio';
import type { PathfinderOperation } from '../../core/document/vector';
import type { CanvasToolId, CanvasToolOptions } from '../../core/tools/operationContract';
import { Canvas, type CanvasContextMenuActions } from '../../engines/canvas/Canvas';
import type { CanvasProps } from '../../engines/canvas/canvasTypes';
import type { CanvasRigEditorProps } from '../../engines/canvas/BoneCanvasOverlay';
import type { MorphCorrespondenceMeta, MotionPathPointSelection } from '../../engines/canvas/MotionPathOverlay';
import type { GpuSceneMetrics, ViewportRendererMode } from '../../engines/canvas/gpu/types';
import type { Alignment, DistributionAxis } from '../../engines/canvas/geometry';
import type { ValidatedToolOperation } from '../../engines/canvas/geometryEngine';
import { FloatingWindow } from '../FloatingWindow';
import { COMPONENT_CANVAS_WINDOW_MIN_WIDTH } from '../windowManager';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import { PrototypeCanvasOverlay, type PrototypeCanvasOverlayProps } from './PrototypeCanvasDock';
import { ToolOptionsBar } from '../ToolOptionsBar';
import { stepCanvasZoom } from './canvasViewState';
import { useStudioPortalContainer } from '../../shared/ui/portalHost';
import { clampContextMenuPosition } from './StudioContextMenu';
import { StudioIcon } from './StudioIcon';
import { isTransparentColor, parseColorWithAlpha } from '../../core/document/styling';
import type { StudioVectorActions } from './inspectorVectorHelpers';
import type { ComponentRecoveryStatus } from './useComponentMasterLifecycle';
import type { PrototypeNodeOverride, PrototypeRuntimeSnapshot } from '../../engines/prototype/runtime';
import {
  formatNodeLogicOwnerBreadcrumb,
  resolveActiveLogicGraphForOwner,
  type NodeLogicOwnerContext,
} from './nodeLogic/ownership';
import {
  DEFAULT_ANIMATION_TIMELINE_RATIO,
  MAX_ANIMATION_TIMELINE_RATIO,
  MIN_ANIMATION_TIMELINE_RATIO,
  clampAnimationTimelineRatio,
  stepAnimationTimelineRatio,
} from './animationWorkspaceModel';
import type {
  BoneAnimationTimelineProps,
  TimelineWorkspaceMode,
} from './BoneAnimationTimeline';

const BoneAnimationTimeline = lazy(() =>
  import('./BoneAnimationTimeline').then((module) => ({ default: module.BoneAnimationTimeline })),
);
import type { StateMachinePanelProps } from './StateMachinePanel';

const StateMachinePanel = lazy(() =>
  import('./StateMachinePanel').then((module) => ({ default: module.StateMachinePanel })),
);

const CANVAS_BG_PRESETS = ['#FFFFFF', '#111827'] as const;

interface PrototypeCanvasVisibilityPortalProps {
  windowId: 'main-canvas' | 'component-canvas';
  enabled: boolean;
  checked: boolean;
  onToggle: () => void;
}

/**
 * Keep the Prototype Canvas switch in the workspace toolbar's screen-space
 * header, but outside the window stacking context. On compact layouts the
 * Layers/Inspector panels intentionally overlay the workspace; a toolbar
 * child can therefore become visually present but impossible to click.
 */
function PrototypeCanvasVisibilityPortal({
  windowId,
  enabled,
  checked,
  onToggle,
}: PrototypeCanvasVisibilityPortalProps) {
  const portalHost = useStudioPortalContainer();
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!enabled) {
      setPosition(null);
      return;
    }

    const shell = document.querySelector<HTMLElement>('.app-shell');
    const workspaceWindow = shell?.querySelector<HTMLElement>(`[data-window-id="${windowId}"]`);
    const toolbar = workspaceWindow?.querySelector<HTMLElement>('.workspace-toolbar');
    if (!shell || !workspaceWindow || !toolbar) {
      setPosition(null);
      return;
    }

    const layersPanel = shell.querySelector<HTMLElement>('.layers-panel');
    const inspectorPanel = shell.querySelector<HTMLElement>('.inspector-panel');

    const updatePosition = () => {
      const toolbarRect = toolbar.getBoundingClientRect();
      const windowRect = workspaceWindow.getBoundingClientRect();
      if (
        toolbarRect.width <= 0
        || toolbarRect.height <= 0
        || windowRect.width <= 0
        || windowRect.height <= 0
        || getComputedStyle(workspaceWindow).display === 'none'
      ) {
        setPosition(null);
        return;
      }

      const layersVisible = Boolean(
        layersPanel
        && !layersPanel.classList.contains('is-hidden')
        && getComputedStyle(layersPanel).display !== 'none',
      );
      const inspectorVisible = Boolean(
        inspectorPanel
        && !inspectorPanel.classList.contains('is-hidden')
        && getComputedStyle(inspectorPanel).display !== 'none',
      );
      const leftBoundary = layersVisible
        ? layersPanel!.getBoundingClientRect().right + 8
        : toolbarRect.left + 8;
      const rightBoundary = inspectorVisible
        ? inspectorPanel!.getBoundingClientRect().left - 8
        : toolbarRect.right - 8;
      const controlWidth = 132;
      const maxLeft = Math.max(toolbarRect.left + 8, rightBoundary - controlWidth);
      const toolbarOutsideViewport = toolbarRect.bottom <= 66;
      // When an old saved floating window leaves its toolbar above the viewport,
      // anchor the recovery toggle at the far edge of the available toolbar lane.
      // This keeps it clickable without covering the artboard's upper-left nodes.
      const preferredLeft = toolbarOutsideViewport && maxLeft >= leftBoundary
        ? maxLeft
        : Math.min(Math.max(toolbarRect.left + 8, leftBoundary), maxLeft);
      // Keep the workspace toggle reachable without changing Canvas geometry/camera.
      const maxVisibleLeft = Math.max(8, window.innerWidth - controlWidth - 8);
      const left = Math.max(8, Math.min(maxVisibleLeft, preferredLeft));
      const preferredTop = toolbarRect.top + Math.max(0, (toolbarRect.height - 26) / 2);
      const maxVisibleTop = Math.max(66, window.innerHeight - 34);
      const top = Math.max(66, Math.min(maxVisibleTop, preferredTop));
      const next = { left, top };
      setPosition((previous) => previous
        && Math.abs(previous.left - next.left) < 0.5
        && Math.abs(previous.top - next.top) < 0.5
          ? previous
          : next);
    };

    updatePosition();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePosition) : null;
    resizeObserver?.observe(shell);
    resizeObserver?.observe(workspaceWindow);
    resizeObserver?.observe(toolbar);
    if (layersPanel) resizeObserver?.observe(layersPanel);
    if (inspectorPanel) resizeObserver?.observe(inspectorPanel);

    const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(updatePosition) : null;
    mutationObserver?.observe(shell, { attributes: true, attributeFilter: ['class'] });
    mutationObserver?.observe(workspaceWindow, { attributes: true, attributeFilter: ['class', 'style'] });
    if (layersPanel) mutationObserver?.observe(layersPanel, { attributes: true, attributeFilter: ['class', 'style'] });
    if (inspectorPanel) mutationObserver?.observe(inspectorPanel, { attributes: true, attributeFilter: ['class', 'style'] });

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [windowId, enabled]);

  if (!enabled || !portalHost || !position) return null;

  return createPortal(
    <div
      class="prototype-canvas-toggle-portal"
      data-testid="prototype-canvas-toggle-portal"
      data-window-id={windowId}
      style={{ left: position.left + 'px', top: position.top + 'px' }}
    >
      <label class="prototype-canvas-workspace-toggle" data-testid="prototype-canvas-workspace-checkbox">
        <input
          type="checkbox"
          data-testid="prototype-canvas-toggle"
          aria-label="Prototype Canvas"
          checked={checked}
          onChange={onToggle}
        />
        <span>Prototype Canvas</span>
      </label>
    </div>,
    portalHost,
  );
}

const COMPONENT_SIZE_PRESETS = [
  { label: 'Compact (320 × 240)', width: 320, height: 240 },
  { label: 'Default (420 × 280)', width: 420, height: 280 },
  { label: 'Card (640 × 480)', width: 640, height: 480 },
  { label: 'Wide (800 × 600)', width: 800, height: 600 },
  { label: 'Square (1080 × 1080)', width: 1080, height: 1080 },
  { label: 'Hero (1440 × 900)', width: 1440, height: 900 },
] as const;

interface ComponentCanvasSizeControlProps {
  width: number;
  height: number;
  onResize: (width: number, height: number) => void;
}

function ComponentCanvasSizeControl({ width, height, onResize }: ComponentCanvasSizeControlProps) {
  const [draftW, setDraftW] = useState(String(Math.round(width)));
  const [draftH, setDraftH] = useState(String(Math.round(height)));

  useEffect(() => {
    setDraftW(String(Math.round(width)));
    setDraftH(String(Math.round(height)));
  }, [width, height]);

  const commit = (rawW: string, rawH: string) => {
    const parsedW = Math.round(Number(rawW));
    const parsedH = Math.round(Number(rawH));
    const nextW = Number.isFinite(parsedW) && parsedW >= 64 ? Math.min(8192, parsedW) : Math.round(width);
    const nextH = Number.isFinite(parsedH) && parsedH >= 64 ? Math.min(8192, parsedH) : Math.round(height);
    setDraftW(String(nextW));
    setDraftH(String(nextH));
    if (nextW !== Math.round(width) || nextH !== Math.round(height)) {
      onResize(nextW, nextH);
    }
  };

  const matchedPreset = COMPONENT_SIZE_PRESETS.find(
    (p) => p.width === Math.round(width) && p.height === Math.round(height),
  );

  return (
    <div
      class="workspace-tools component-canvas-size-control"
      role="group"
      aria-label="Component canvas dimensions"
      data-testid="component-canvas-size-control"
    >
      <label class="component-size-field" title="Component canvas width (64–8192 px)">
        <span>W</span>
        <NumericInput
          min="64"
          max="8192"
          step="10"
          aria-label="Component canvas width"
          data-testid="component-canvas-width-input"
          value={draftW}
          onInput={(event) => setDraftW((event.target as HTMLInputElement).value)}
          onBlur={() => commit(draftW, draftH)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit(draftW, draftH);
              (event.target as HTMLInputElement).blur();
            } else if (event.key === 'Escape') {
              setDraftW(String(Math.round(width)));
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
      </label>
      <span class="component-size-times" aria-hidden="true">×</span>
      <label class="component-size-field" title="Component canvas height (64–8192 px)">
        <span>H</span>
        <NumericInput
          min="64"
          max="8192"
          step="10"
          aria-label="Component canvas height"
          data-testid="component-canvas-height-input"
          value={draftH}
          onInput={(event) => setDraftH((event.target as HTMLInputElement).value)}
          onBlur={() => commit(draftW, draftH)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit(draftW, draftH);
              (event.target as HTMLInputElement).blur();
            } else if (event.key === 'Escape') {
              setDraftH(String(Math.round(height)));
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
      </label>
      <select
        class="component-size-preset"
        aria-label="Component canvas size presets"
        data-testid="component-canvas-size-preset"
        title="Quick component canvas size presets"
        value={matchedPreset ? `${matchedPreset.width}x${matchedPreset.height}` : ''}
        onChange={(event) => {
          const val = (event.target as HTMLSelectElement).value;
          const [wStr, hStr] = val.split('x');
          const nextW = Number(wStr);
          const nextH = Number(hStr);
          if (Number.isFinite(nextW) && Number.isFinite(nextH)) {
            onResize(nextW, nextH);
          }
        }}
      >
        <option value="" disabled>
          Preset
        </option>
        {COMPONENT_SIZE_PRESETS.map((preset) => (
          <option key={preset.label} value={`${preset.width}x${preset.height}`}>
            {preset.label}
          </option>
        ))}
      </select>
    </div>
  );
}

interface RendererModeMenuProps {
  rendererMode: ViewportRendererMode;
  gpuMetrics: GpuSceneMetrics | null;
  onChangeMode: (mode: ViewportRendererMode) => void;
}

function RendererModeMenu({ rendererMode, gpuMetrics, onChangeMode }: RendererModeMenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const computeMenuCoords = useCallback((): { x: number; y: number } | null => {
    const anchorEl = anchorRef.current ?? triggerRef.current;
    if (!anchorEl) return null;
    const rect = anchorEl.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const menuW = popoverRef.current?.offsetWidth || 232;
    const menuH = popoverRef.current?.offsetHeight || 180;
    return clampContextMenuPosition(rect.left, rect.bottom + 6, menuW, menuH, vw, vh);
  }, []);

  const openMenu = useCallback(() => {
    setCoords(computeMenuCoords());
    setOpen(true);
  }, [computeMenuCoords]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setCoords(null);
  }, []);

  const toggleMenu = useCallback(() => {
    setOpen((prev) => {
      if (prev) {
        setCoords(null);
        return false;
      }
      setCoords(computeMenuCoords());
      return true;
    });
  }, [computeMenuCoords]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const updatePosition = () => {
      const next = computeMenuCoords();
      if (next) setCoords(next);
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('fullscreenchange', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('fullscreenchange', updatePosition);
    };
  }, [open, computeMenuCoords]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (anchorRef.current?.contains(target)) return;
        if (popoverRef.current?.contains(target)) return;
      }
      closeMenu();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, closeMenu]);

  const currentLabel = rendererMode === 'gpu-hybrid' ? 'GPU' : rendererMode === 'svg-dom' ? 'SVG' : 'Auto';
  const resolvedCoords = coords ?? (open ? computeMenuCoords() : null);

  const menuEl = open ? (
    <div
      ref={popoverRef}
      class="canvas-renderer-menu"
      role="menu"
      aria-label="Canvas viewport renderer"
      data-testid="canvas-renderer-menu"
      style={
        resolvedCoords
          ? { position: 'fixed', left: `${resolvedCoords.x}px`, top: `${resolvedCoords.y}px`, right: 'auto', zIndex: 4000 }
          : { position: 'fixed', left: '12px', top: '48px', right: 'auto', zIndex: 4000 }
      }
    >
      <div class="studio-opt-popover-title">Viewport Renderer</div>
      {([
        { id: 'auto', label: 'Auto (Recommended)', detail: 'SVG < 250 layers · GPU ≥ 250' },
        { id: 'gpu-hybrid', label: 'Hybrid GPU', detail: 'WebGL2 SDF + 512px Tile Cache' },
        { id: 'svg-dom', label: 'SVG DOM', detail: 'Pure vector DOM rendering' },
      ] as const).map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitemradio"
          aria-checked={rendererMode === item.id}
          class={`studio-opt-popover-item${rendererMode === item.id ? ' is-active' : ''}`}
          onClick={() => {
            onChangeMode(item.id);
            closeMenu();
          }}
        >
          <span class="renderer-menu-copy">
            <strong>{item.label}</strong>
            <small>{item.detail}</small>
          </span>
          {rendererMode === item.id && <span aria-hidden="true">✓</span>}
        </button>
      ))}
      {gpuMetrics && (
        <>
          <div class="studio-opt-popover-divider" role="separator" />
          <div class="renderer-menu-metrics">
            {gpuMetrics.backend} · {gpuMetrics.instancedPrimitives} primitives · {gpuMetrics.lastFrameMs.toFixed(1)}ms
          </div>
        </>
      )}
    </div>
  ) : null;

  const portalHost = useStudioPortalContainer();

  return (
    <div class="canvas-renderer-popover" ref={anchorRef} data-window-no-drag="true">
      <button
        ref={triggerRef}
        type="button"
        class={`renderer-mode-compact-btn${open ? ' is-open' : ''}${gpuMetrics ? ' is-gpu-active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="canvas-renderer-menu-btn"
        data-window-no-drag="true"
        title={
          gpuMetrics
            ? `Hybrid GPU (${gpuMetrics.backend}) · ${gpuMetrics.instancedPrimitives} instanced · ${gpuMetrics.lastFrameMs.toFixed(1)} ms`
            : 'Canvas viewport renderer (Auto switches to Hybrid GPU at 250+ layers)'
        }
        onClick={(event) => {
          event.stopPropagation();
          toggleMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            openMenu();
          }
        }}
      >
        <span>{currentLabel}</span>
        <span class="renderer-mode-caret" aria-hidden="true">▾</span>
      </button>
      {menuEl && (portalHost ? createPortal(menuEl, portalHost) : menuEl)}
    </div>
  );
}

interface CanvasBackgroundControlProps {
  background: string;
  onChangeBackground: (background: string) => void;
  scope: 'main' | 'component';
}

function CanvasBackgroundControl({ background, onChangeBackground, scope }: CanvasBackgroundControlProps) {
  const isTransparent = isTransparentColor(background);
  const parsed = parseColorWithAlpha(background, '#FFFFFF');
  const [compactOpen, setCompactOpen] = useState(false);
  return (
    <div
      class={`canvas-bg-control${compactOpen ? ' is-compact-open' : ''}`}
      role="group"
      aria-label={`${scope === 'component' ? 'Component canvas' : 'Canvas'} background`}
      data-testid="canvas-bg-control"
      data-canvas-bg-scope={scope}
    >
      <button
        type="button"
        class="canvas-bg-compact-trigger"
        aria-haspopup="true"
        aria-expanded={compactOpen}
        onClick={() => setCompactOpen((open) => !open)}
        title="Canvas background options"
      >
        BG
      </button>
      <div class="canvas-bg-options">
      <button
        type="button"
        class={`canvas-bg-checker-btn${isTransparent ? ' is-active' : ''}`}
        data-testid="canvas-bg-transparent"
        title="Transparent checkerboard background"
        aria-label="Transparent canvas background"
        aria-pressed={isTransparent}
        onClick={() => onChangeBackground('#00000000')}
      />
      <label class="canvas-bg-color-wrap" title={isTransparent ? 'Pick solid background color' : `Background color (${background})`}>
        <input
          type="color"
          class="canvas-bg-color-input"
          data-testid="canvas-bg-color"
          aria-label="Canvas background color"
          value={parsed.hex}
          onInput={(event) => onChangeBackground(event.currentTarget.value)}
        />
      </label>
      <div class="canvas-bg-presets" aria-label="Quick background colors">
        {CANVAS_BG_PRESETS.map((hex) => {
          const active = !isTransparent && parsed.hex.toUpperCase() === hex;
          return (
            <button
              key={hex}
              type="button"
              class={`canvas-bg-preset-dot${active ? ' is-active' : ''}`}
              style={{ backgroundColor: hex }}
              title={`Set canvas background to ${hex}`}
              aria-label={`Set canvas background to ${hex}`}
              aria-pressed={active}
              onClick={() => onChangeBackground(hex)}
            />
          );
        })}
      </div>
      </div>
    </div>
  );
}

const LazyNodeLogicWorkspace = lazy(() => import('./NodeLogicWorkspace'));

interface AlignmentToolsProps {
  selectedCount: number;
  onAlign: (alignment: Alignment) => void;
  onDistribute: (axis: DistributionAxis) => void;
}

function AlignmentTools({ selectedCount, onAlign, onDistribute }: AlignmentToolsProps) {
  if (selectedCount <= 1) return null;
  return (
    <div class="alignment-tools" aria-label="Align selected layers">
      <button title="Align left" aria-label="Align left" onClick={() => onAlign('left')}>⇤</button>
      <button title="Align horizontal center" aria-label="Align horizontal center" onClick={() => onAlign('horizontal-center')}>↔</button>
      <button title="Align right" aria-label="Align right" onClick={() => onAlign('right')}>⇥</button>
      <button title="Distribute horizontally" aria-label="Distribute horizontally" disabled={selectedCount < 3} onClick={() => onDistribute('horizontal')}>⇌</button>
      <button title="Align top" aria-label="Align top" onClick={() => onAlign('top')}>⇡</button>
      <button title="Align vertical center" aria-label="Align vertical center" onClick={() => onAlign('vertical-center')}>↕</button>
      <button title="Align bottom" aria-label="Align bottom" onClick={() => onAlign('bottom')}>⇣</button>
      <button title="Distribute vertically" aria-label="Distribute vertically" disabled={selectedCount < 3} onClick={() => onDistribute('vertical')}>⇅</button>
    </div>
  );
}

export interface MainCanvasWindowProps {
  prototypeCanvasVisible?: boolean;
  prototypeCanvasToggleEnabled?: boolean;
  onTogglePrototypeCanvas?: () => void;
  onPanChange?: (pan: { x: number; y: number }) => void;
  prototypeCanvasOverlayProps?: PrototypeCanvasOverlayProps;
  prototypeMode?: 'edit' | 'interact';
  editingStateLabel?: string | null;
  onPrototypeModeChange?: (mode: 'edit' | 'interact') => void;
  onResetPrototypePreview?: () => void;
  onPrototypeEvent?: CanvasProps['onPrototypeEvent'];
  visible: boolean;
  active?: boolean;
  minimized: boolean;
  closed: boolean;
  floating: boolean;
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  document: FolioDocument;
  components: ComponentDefinition[];
  designTokens: DesignTokenCollection;
  assets?: readonly AssetReference[];
  activeBreakpoint: BreakpointId;
  selectedNodeIds: string[];
  selectedNodes: DesignNode[];
  toolId: CanvasToolId;
  toolOptions: CanvasToolOptions;
  zoom: number;
  pan: { x: number; y: number };
  canUndo: boolean;
  canRedo: boolean;
  onChangeBreakpoint: (bp: BreakpointId) => void;
  onPositionChange: (position: { x: number; y: number }) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  onFocus: () => void;
  onFocusMinimized: () => void;
  onHoverHint: () => void;
  onAlign: (alignment: Alignment) => void;
  onDistribute: (axis: DistributionAxis) => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomChange: (next: number | ((current: number) => number)) => void;
  onResetView?: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onToggleFloating: () => void;
  onClose: () => void;
  onCloseMinimized: () => void;
  onChangeToolOptions: (patch: Partial<CanvasToolOptions>) => void;
  onPathfinder: (op: PathfinderOperation) => void;
  onConvertToPath: () => void;
  onFlip: (axis: 'horizontal' | 'vertical') => void;
  onRotate90: () => void;
  onSimplifyPath: () => void;
  onTogglePathClosed: () => void;
  onSelectTool: (nextTool: CanvasToolId) => void;
  onToolOperation: (operation: ValidatedToolOperation) => void;
  onToolOperationBatch: (operations: readonly ValidatedToolOperation[]) => void;
  onLayerDrop: (nodeIds: string[]) => void;
  onDropImageFiles?: (files: readonly File[], point: { x: number; y: number }) => void;
  onChangeBackground?: (background: string) => void;
  onUpdateDocumentHeight?: CanvasProps['onUpdateDocumentHeight'];
  onCommitDocumentHeight?: CanvasProps['onCommitDocumentHeight'];
  animationTimeMs?: number;
  hasAnimatedComponents?: boolean;
  componentAnimPlaying?: boolean;
  onToggleComponentAnimPlaying?: () => void;
  studioActions?: StudioVectorActions;
  canvasContextMenuExtras?: Partial<CanvasContextMenuActions>;
  motionPaths?: readonly MotionPathBinding[];
  motionPathSpacingDotsByNodeId?: Readonly<Record<string, readonly MotionPathSpacingDot[]>>;
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onUpdateMotionPath?: (
    binding: MotionPathBinding,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  showMorphCorrespondence?: boolean;
  morphCorrespondenceMetaByNodeId?: Readonly<Record<string, MorphCorrespondenceMeta>>;
  onPickMorphStartVertex?: (nodeId: string, shiftDelta: number, vertexCount: number) => void;
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  instanceRigPosesByPath?: InstanceRigPoseMap;
  rigEditor?: CanvasRigEditorProps;
  pageRigModeActive?: boolean;
  onTogglePageRigMode?: () => void;
  pageRigTimeline?: BoneAnimationTimelineProps | null;
  pageStateMachineTimeline?: Omit<StateMachinePanelProps, 'modeSwitcher'> | null;
}

export function MainCanvasWindow({
  prototypeCanvasVisible = false,
  prototypeCanvasToggleEnabled = false,
  onTogglePrototypeCanvas,
  onPanChange,
  prototypeCanvasOverlayProps,
  prototypeMode = 'edit',
  editingStateLabel = null,
  onPrototypeModeChange,
  onResetPrototypePreview,
  onPrototypeEvent,
  visible,
  minimized,
  closed,
  floating,
  position,
  size,
  zIndex,
  document,
  components,
  designTokens,
  assets,
  activeBreakpoint,
  selectedNodeIds,
  selectedNodes,
  toolId,
  toolOptions,
  zoom,
  pan,
  canUndo,
  canRedo,
  onChangeBreakpoint,
  onPositionChange,
  onSizeChange,
  onFocus,
  onFocusMinimized,
  onHoverHint,
  onAlign,
  onDistribute,
  onUndo,
  onRedo,
  onZoomChange,
  onResetView,
  onMinimize,
  onRestore,
  onToggleFloating,
  onClose,
  onCloseMinimized,
  onChangeToolOptions,
  onPathfinder,
  onConvertToPath,
  onFlip,
  onRotate90,
  onSimplifyPath,
  onTogglePathClosed,
  onSelectTool,
  onToolOperation,
  onToolOperationBatch,
  onLayerDrop,
  onDropImageFiles,
  onChangeBackground,
  onUpdateDocumentHeight,
  onCommitDocumentHeight,
  animationTimeMs,
  hasAnimatedComponents = false,
  componentAnimPlaying = true,
  onToggleComponentAnimPlaying,
  studioActions,
  canvasContextMenuExtras,
  motionPaths,
  motionPathSpacingDotsByNodeId,
  selectedMotionPathPoint,
  onSelectMotionPathPoint,
  onUpdateMotionPath,
  showMorphCorrespondence,
  morphCorrespondenceMetaByNodeId,
  onPickMorphStartVertex,
  nodeOverrides,
  instanceRigPosesByPath,
  rigEditor,
  pageRigModeActive = false,
  onTogglePageRigMode,
  pageRigTimeline = null,
  pageStateMachineTimeline = null,
}: MainCanvasWindowProps) {
  const [rendererMode, setRendererMode] = useState<ViewportRendererMode>('auto');
  const [gpuMetrics, setGpuMetrics] = useState<GpuSceneMetrics | null>(null);
  const [pageRigTimelineRatio, setPageRigTimelineRatio] = useState<number>(DEFAULT_ANIMATION_TIMELINE_RATIO);
  const [pageRigDockTab, setPageRigDockTab] = useState<'bones' | 'state-machine'>('bones');
  const [isResizingRigTimeline, setIsResizingRigTimeline] = useState(false);
  const pageRigSplitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pageRigModeActive) {
      setPageRigTimelineRatio(
        pageRigDockTab === 'state-machine' ? Math.max(0.42, DEFAULT_ANIMATION_TIMELINE_RATIO) : DEFAULT_ANIMATION_TIMELINE_RATIO,
      );
    }
  }, [pageRigModeActive]);

  const handleChangePageRigDockTab = (mode: TimelineWorkspaceMode) => {
    const nextTab: 'bones' | 'state-machine' = mode === 'state-machine' ? 'state-machine' : 'bones';
    setPageRigDockTab(nextTab);
    if (nextTab === 'state-machine') {
      setPageRigTimelineRatio((prev) => (prev < 0.36 ? 0.44 : prev));
    }
  };

  const handlePageRigSplitPointerDown = useCallback((event: PointerEvent) => {
    event.preventDefault();
    const container = pageRigSplitRef.current;
    if (!container) return;
    setIsResizingRigTimeline(true);

    const updateFromClientY = (clientY: number) => {
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const bottomDistance = rect.bottom - clientY;
      setPageRigTimelineRatio(clampAnimationTimelineRatio(bottomDistance / rect.height));
    };

    const handleMove = (moveEvent: PointerEvent) => updateFromClientY(moveEvent.clientY);
    const handleUp = () => {
      setIsResizingRigTimeline(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  }, []);

  const handlePageRigSplitKeyDown = useCallback((event: KeyboardEvent) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setPageRigTimelineRatio((prev) => stepAnimationTimelineRatio(prev, 'expand'));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setPageRigTimelineRatio((prev) => stepAnimationTimelineRatio(prev, 'shrink'));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setPageRigTimelineRatio(DEFAULT_ANIMATION_TIMELINE_RATIO);
    }
  }, []);

  const handleGpuMetrics = useCallback((next: GpuSceneMetrics | null) => {
    setGpuMetrics((prev) => {
      if (prev === next) return prev;
      if (
        prev &&
        next &&
        prev.backend === next.backend &&
        prev.totalNodes === next.totalNodes &&
        prev.instancedPrimitives === next.instancedPrimitives &&
        prev.richNodes === next.richNodes &&
        prev.culledNodes === next.culledNodes
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const mergedContextMenuActions: CanvasContextMenuActions | undefined = studioActions
    ? {
        ...studioActions,
        onConvertToPath,
        onFlip,
        onChangeBackground,
        onResetView: onResetView ?? (() => onZoomChange(1)),
        ...canvasContextMenuExtras,
      }
    : undefined;

  return (
    <>
      {visible && (
        <FloatingWindow
          as="main"
          id="main-canvas"
          className={`workspace main-canvas-window${floating ? ' canvas-floating' : ''}`}
          floating={floating}
          draggable={floating}
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocus}
          onMouseEnter={onHoverHint}
        >
          <div class={`workspace-toolbar${floating ? ' workspace-toolbar-draggable' : ''}`}>
            <div class="breadcrumb">
              <strong>{document.name}</strong>
              <div class="breakpoint-switcher" role="group" aria-label="Responsive breakpoint preview">
                {([
                  { id: 'desktop', label: 'Desktop', icon: 'desktop', width: '1440' },
                  { id: 'tablet', label: 'Tablet', icon: 'tablet', width: '768' },
                  { id: 'mobile', label: 'Mobile', icon: 'mobile', width: '390' },
                ] as const).map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    class={`breakpoint-btn ${activeBreakpoint === bp.id ? 'is-active' : ''}`}
                    title={`${bp.label} (${bp.width}px)`}
                    aria-label={`${bp.label} breakpoint (${bp.width}px)`}
                    aria-pressed={activeBreakpoint === bp.id}
                    onClick={() => onChangeBreakpoint(bp.id)}
                  >
                    <StudioIcon name={bp.icon} />
                    <span>{bp.label}</span>
                  </button>
                ))}
              </div>
              <select
                class="main-canvas-breakpoint-select"
                data-testid="main-canvas-breakpoint-select"
                aria-label="Responsive breakpoint preview"
                value={activeBreakpoint}
                onChange={(event) => onChangeBreakpoint((event.currentTarget as HTMLSelectElement).value as BreakpointId)}
              >
                <option value="desktop">Desktop · 1440px</option>
                <option value="tablet">Tablet · 768px</option>
                <option value="mobile">Mobile · 390px</option>
              </select>
              <RendererModeMenu
                rendererMode={rendererMode}
                gpuMetrics={gpuMetrics}
                onChangeMode={setRendererMode}
              />
              {onPrototypeModeChange && (
                <div class="prototype-mode-controls" role="group" aria-label="Prototype canvas mode">
                  <button type="button" class={prototypeMode === 'edit' ? 'is-active' : ''} aria-pressed={prototypeMode === 'edit'} data-testid="main-prototype-edit-mode" onClick={() => onPrototypeModeChange('edit')}>Edit Mode</button>
                  <button type="button" class={prototypeMode === 'interact' ? 'is-active' : ''} aria-pressed={prototypeMode === 'interact'} data-testid="main-prototype-interact-mode" onClick={() => onPrototypeModeChange('interact')}>Interact Mode</button>
                  {prototypeMode === 'edit' && editingStateLabel && (
                    <span class="prototype-editing-state" data-testid="main-editing-state">Editing State: {editingStateLabel}</span>
                  )}
                  {prototypeMode === 'edit' && editingStateLabel && onResetPrototypePreview && (
                    <button type="button" data-testid="main-reset-prototype-state" onClick={onResetPrototypePreview}>Reset</button>
                  )}
                </div>
              )}
            </div>
            <div class="canvas-window-tools">
              {selectedNodeIds.length > 1 && (
                <div class="main-canvas-alignment-full">
                  <AlignmentTools
                    selectedCount={selectedNodeIds.length}
                    onAlign={onAlign}
                    onDistribute={onDistribute}
                  />
                </div>
              )}
              <div class="main-canvas-full-actions">
                {onTogglePageRigMode && (
                  <button
                    type="button"
                    class={`page-rig-mode-btn${pageRigModeActive ? ' is-active' : ''}`}
                    data-testid="main-canvas-rig-mode-btn"
                    aria-pressed={pageRigModeActive}
                    title={
                      pageRigModeActive
                        ? 'Exit Page Rig Mode and return to Design Tools'
                        : 'Enter Page Rig Mode (Animation & Bone Tools for this Page)'
                    }
                    onClick={onTogglePageRigMode}
                  >
                    <StudioIcon name="bone" />
                    <span>{pageRigModeActive ? 'Rig Mode' : 'Rig'}</span>
                  </button>
                )}
                {hasAnimatedComponents && onToggleComponentAnimPlaying && (
                  <button
                    type="button"
                    class={`canvas-anim-toggle-btn${componentAnimPlaying ? ' is-playing' : ''}`}
                    data-testid="canvas-component-anim-toggle"
                    title={componentAnimPlaying ? 'Pause animated components on page' : 'Play animated components on page'}
                    aria-label={componentAnimPlaying ? 'Pause animated components on page' : 'Play animated components on page'}
                    aria-pressed={componentAnimPlaying}
                    onClick={onToggleComponentAnimPlaying}
                  >
                    <StudioIcon name={componentAnimPlaying ? 'pause' : 'play'} />
                  </button>
                )}
              </div>
              {onChangeBackground && (
                <CanvasBackgroundControl
                  background={document.background}
                  onChangeBackground={onChangeBackground}
                  scope="main"
                />
              )}
              <div class="workspace-tools main-canvas-view-tools">
                <button class="history-button" title="Undo" disabled={!canUndo} onClick={onUndo}>
                  <StudioIcon name="undo" />
                </button>
                <button class="history-button" title="Redo" disabled={!canRedo} onClick={onRedo}>
                  <StudioIcon name="redo" />
                </button>
                <span class="workspace-divider" />
                <button class="zoom-button" title="Zoom out" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'out'))}>
                  <StudioIcon name="minus" />
                </button>
                <button
                  type="button"
                  class="zoom-value"
                  title="Reset zoom and center canvas"
                  onClick={() => (onResetView ? onResetView() : onZoomChange(1))}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button class="zoom-button" title="Zoom in" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'in'))}>
                  <StudioIcon name="plus" />
                </button>
              </div>
              {selectedNodeIds.length > 1 && (
                <details class="main-canvas-compact-menu main-canvas-alignment-menu" data-testid="main-canvas-alignment-menu">
                  <summary>Align</summary>
                  <div class="main-canvas-menu-popover">
                    <AlignmentTools
                      selectedCount={selectedNodeIds.length}
                      onAlign={onAlign}
                      onDistribute={onDistribute}
                    />
                  </div>
                </details>
              )}
              {(onTogglePageRigMode || (hasAnimatedComponents && onToggleComponentAnimPlaying)) && (
                <details class="main-canvas-compact-menu main-canvas-extra-menu" data-testid="main-canvas-extra-menu">
                  <summary>More</summary>
                  <div class="main-canvas-menu-popover">
                    {onTogglePageRigMode && (
                      <button
                        type="button"
                        class="main-canvas-menu-action"
                        aria-pressed={pageRigModeActive}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          onTogglePageRigMode();
                        }}
                      >
                        <StudioIcon name="bone" />
                        <span>{pageRigModeActive ? 'Exit Rig Mode' : 'Enter Rig Mode'}</span>
                      </button>
                    )}
                    {hasAnimatedComponents && onToggleComponentAnimPlaying && (
                      <button
                        type="button"
                        class="main-canvas-menu-action"
                        aria-pressed={componentAnimPlaying}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          onToggleComponentAnimPlaying();
                        }}
                      >
                        <StudioIcon name={componentAnimPlaying ? 'pause' : 'play'} />
                        <span>{componentAnimPlaying ? 'Pause page animations' : 'Play page animations'}</span>
                      </button>
                    )}
                  </div>
                </details>
              )}
              <details class="main-canvas-compact-menu main-canvas-view-menu" data-testid="main-canvas-view-menu">
                <summary>View</summary>
                <div class="main-canvas-menu-popover">
                  <button type="button" class="main-canvas-menu-action" disabled={!canUndo} onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open');
                    onUndo();
                  }}>
                    <StudioIcon name="undo" />
                    <span>Undo</span>
                  </button>
                  <button type="button" class="main-canvas-menu-action" disabled={!canRedo} onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open');
                    onRedo();
                  }}>
                    <StudioIcon name="redo" />
                    <span>Redo</span>
                  </button>
                  <div class="main-canvas-menu-divider" />
                  <div class="main-canvas-menu-zoom-row">
                    <button type="button" class="main-canvas-menu-action" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'out'))}>
                      <StudioIcon name="minus" />
                      <span>Zoom out</span>
                    </button>
                    <button
                      type="button"
                      class="main-canvas-menu-zoom-value"
                      title="Reset zoom and center canvas"
                      onClick={() => {
                        onResetView ? onResetView() : onZoomChange(1);
                      }}
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <button type="button" class="main-canvas-menu-action" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'in'))}>
                      <StudioIcon name="plus" />
                      <span>Zoom in</span>
                    </button>
                  </div>
                </div>
              </details>
              <div class="workspace-window-controls" aria-label="Canvas window controls">
                <button type="button" class="window-control window-control-minimize" title="Minimize canvas" aria-label="Minimize canvas" onClick={onMinimize} />
                <button
                  type="button"
                  class="window-control"
                  title={floating ? 'Dock Canvas' : 'Float Canvas'}
                  aria-label={floating ? 'Dock Canvas' : 'Float Canvas'}
                  aria-pressed={floating}
                  onClick={onToggleFloating}
                >
                  {floating ? '▣' : '□'}
                </button>
                <button type="button" class="window-control window-control-close" title="Close Canvas window" aria-label="Close Canvas window" onClick={onClose}>
                  ×
                </button>
              </div>
            </div>
          </div>
          <div class="canvas-workspace">
            <ToolOptionsBar
              workspace="main"
              toolId={toolId}
              toolOptions={toolOptions}
              selectedNodes={selectedNodes}
              designTokens={designTokens}
              onChangeOptions={onChangeToolOptions}
              onPathfinder={onPathfinder}
              onConvertToPath={onConvertToPath}
              onFlip={onFlip}
              onRotate90={onRotate90}
              onSimplifyPath={onSimplifyPath}
              onTogglePathClosed={onTogglePathClosed}
              onSelectTool={onSelectTool}
              studioActions={studioActions}
            />
            <div class="canvas-primary-stage">
            {pageRigModeActive && pageRigTimeline ? (
              <div
                ref={pageRigSplitRef}
                class={`page-rig-workspace-split${isResizingRigTimeline ? ' is-resizing' : ''}`}
                data-testid="page-rig-workspace-split"
              >
                <div class="page-rig-canvas-pane" style={{ flex: '1 1 0%' }}>
                  <Canvas
                    prototypeMode={prototypeMode}
                    onPrototypeEvent={onPrototypeEvent}
                    document={document}
                    components={components}
                    designTokens={designTokens}
                    assets={assets}
                    activeBreakpoint={activeBreakpoint}
                    selectedNodeIds={selectedNodeIds as string[]}
                    toolId={toolId}
                    workspace="main"
                    toolOptions={toolOptions}
                    zoom={zoom}
                    pan={pan}
                    onPanChange={onPanChange}
                    workspaceOverlay={prototypeCanvasToggleEnabled && prototypeCanvasVisible && prototypeCanvasOverlayProps ? (
                      <PrototypeCanvasOverlay {...prototypeCanvasOverlayProps} zoom={zoom} pan={pan} onPanChange={onPanChange ?? (() => {})} onZoomChange={(next) => onZoomChange(next)} />
                    ) : undefined}
                    onToolOperation={onToolOperation}
                    onToolOperationBatch={onToolOperationBatch}
                    onLayerDrop={onLayerDrop}
                    onDropImageFiles={onDropImageFiles}
                    onUpdateDocumentHeight={onUpdateDocumentHeight}
                    onCommitDocumentHeight={onCommitDocumentHeight}
                    rendererMode={editingStateLabel ? 'svg-dom' : rendererMode}
                    onGpuMetrics={handleGpuMetrics}
                    animationTimeMs={animationTimeMs}
                    contextMenuActions={mergedContextMenuActions}
                    motionPaths={motionPaths}
                    motionPathSpacingDotsByNodeId={motionPathSpacingDotsByNodeId}
                    selectedMotionPathPoint={selectedMotionPathPoint}
                    onSelectMotionPathPoint={onSelectMotionPathPoint}
                    onUpdateMotionPath={onUpdateMotionPath}
                    showMorphCorrespondence={showMorphCorrespondence}
                    morphCorrespondenceMetaByNodeId={morphCorrespondenceMetaByNodeId}
                    onPickMorphStartVertex={onPickMorphStartVertex}
                    nodeOverrides={nodeOverrides}
                    instanceRigPosesByPath={instanceRigPosesByPath}
                    rigEditor={rigEditor}
                  />
                </div>
                <div
                  class={`animation-split-resizer${isResizingRigTimeline ? ' is-dragging' : ''}`}
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize Bone Animation Timeline"
                  aria-valuemin={Math.round(MIN_ANIMATION_TIMELINE_RATIO * 100)}
                  aria-valuemax={Math.round(MAX_ANIMATION_TIMELINE_RATIO * 100)}
                  aria-valuenow={Math.round(pageRigTimelineRatio * 100)}
                  tabIndex={0}
                  title="Drag to resize Bone Timeline (double-click or press Home to reset to 90:10)"
                  data-testid="page-rig-split-resizer"
                  onPointerDown={handlePageRigSplitPointerDown}
                  onKeyDown={handlePageRigSplitKeyDown}
                  onDblClick={() => setPageRigTimelineRatio(DEFAULT_ANIMATION_TIMELINE_RATIO)}
                >
                  <span class="animation-split-resizer-grip" aria-hidden="true" />
                </div>
                <section
                  class={`page-rig-timeline-pane${pageRigTimelineRatio <= 0.14 ? ' is-compact-timeline' : ''}`}
                  data-testid="page-rig-timeline-pane"
                  aria-label={
                    pageRigDockTab === 'state-machine' && pageStateMachineTimeline
                      ? 'Page Animation State Machine'
                      : 'Page Rig Bone Animation Timeline'
                  }
                  style={{ flex: `0 0 ${Math.round(pageRigTimelineRatio * 1000) / 10}%` }}
                >
                  {pageRigDockTab === 'state-machine' && pageStateMachineTimeline ? (
                    <Suspense
                      fallback={<div class="panel-loading" role="status" aria-live="polite">Loading State Machine runtime…</div>}
                    >
                    <StateMachinePanel
                      {...pageStateMachineTimeline}
                      modeSwitcher={{
                        activeMode: 'state-machine',
                        onChangeMode: handleChangePageRigDockTab,
                        rigCount: pageRigTimeline.rigs.length,
                        stateMachineCount: pageStateMachineTimeline.controller.scopeMachines.length,
                        hasStateMachine: true,
                        hideMotionTab: true,
                      }}
                    />
                    </Suspense>
                  ) : (
                    <Suspense
                      fallback={<div class="panel-loading" role="status" aria-live="polite">Loading Bone Animation runtime…</div>}
                    >
                    <BoneAnimationTimeline
                      {...pageRigTimeline}
                      modeSwitcher={
                        pageStateMachineTimeline
                          ? {
                              activeMode: 'bones',
                              onChangeMode: handleChangePageRigDockTab,
                              rigCount: pageRigTimeline.rigs.length,
                              stateMachineCount: pageStateMachineTimeline.controller.scopeMachines.length,
                              hasStateMachine: true,
                              hideMotionTab: true,
                            }
                          : undefined
                      }
                    />
                    </Suspense>
                  )}
                </section>
              </div>
            ) : (
              <Canvas
                    prototypeMode={prototypeMode}
                    onPrototypeEvent={onPrototypeEvent}
                document={document}
                components={components}
                designTokens={designTokens}
                assets={assets}
                activeBreakpoint={activeBreakpoint}
                selectedNodeIds={selectedNodeIds as string[]}
                toolId={toolId}
                workspace="main"
                toolOptions={toolOptions}
                zoom={zoom}
                pan={pan}
                onPanChange={onPanChange}
                workspaceOverlay={prototypeCanvasToggleEnabled && prototypeCanvasVisible && prototypeCanvasOverlayProps ? (
                  <PrototypeCanvasOverlay {...prototypeCanvasOverlayProps} zoom={zoom} pan={pan} onPanChange={onPanChange ?? (() => {})} onZoomChange={(next) => onZoomChange(next)} />
                ) : undefined}
                onToolOperation={onToolOperation}
                onToolOperationBatch={onToolOperationBatch}
                onLayerDrop={onLayerDrop}
                onDropImageFiles={onDropImageFiles}
                onUpdateDocumentHeight={onUpdateDocumentHeight}
                onCommitDocumentHeight={onCommitDocumentHeight}
                rendererMode={editingStateLabel ? 'svg-dom' : rendererMode}
                onGpuMetrics={handleGpuMetrics}
                animationTimeMs={animationTimeMs}
                contextMenuActions={mergedContextMenuActions}
                motionPaths={motionPaths}
                motionPathSpacingDotsByNodeId={motionPathSpacingDotsByNodeId}
                selectedMotionPathPoint={selectedMotionPathPoint}
                onSelectMotionPathPoint={onSelectMotionPathPoint}
                onUpdateMotionPath={onUpdateMotionPath}
                showMorphCorrespondence={showMorphCorrespondence}
                morphCorrespondenceMetaByNodeId={morphCorrespondenceMetaByNodeId}
                onPickMorphStartVertex={onPickMorphStartVertex}
                nodeOverrides={nodeOverrides}
                instanceRigPosesByPath={instanceRigPosesByPath}
                rigEditor={rigEditor}
              />
            )}
            </div>
          </div>
        </FloatingWindow>
      )}

      {minimized && !closed && (
        <FloatingWindow
          as="div"
          id="main-canvas"
          className="canvas-minimized-window"
          minimized
          draggable
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocusMinimized}
        >
          <div class="canvas-minimized-titlebar">
            <StudioIcon name="canvas" />
            <strong>{document.name}</strong>
            <button type="button" class="minimized-restore-control" title="Restore Canvas" aria-label="Restore Canvas" onClick={onRestore} />
            <button type="button" title="Close Canvas" aria-label="Close Canvas" onClick={onCloseMinimized}>×</button>
          </div>
        </FloatingWindow>
      )}
      <PrototypeCanvasVisibilityPortal
        windowId="main-canvas"
        enabled={prototypeCanvasToggleEnabled && visible && !minimized && !closed}
        checked={prototypeCanvasVisible}
        onToggle={() => onTogglePrototypeCanvas?.()}
      />
    </>
  );
}

export function normalizeCanvasDocument(document: FolioDocument | null | undefined): FolioDocument | null {
  if (!document) return null;
  if (Array.isArray(document.nodes)) return document;
  return { ...document, nodes: [] };
}

export interface ComponentCanvasWindowProps {
  prototypeCanvasVisible?: boolean;
  prototypeCanvasToggleEnabled?: boolean;
  onTogglePrototypeCanvas?: () => void;
  onPanChange?: (pan: { x: number; y: number }) => void;
  prototypeCanvasOverlayProps?: PrototypeCanvasOverlayProps;
  prototypeMode?: 'edit' | 'interact';
  editingStateLabel?: string | null;
  onPrototypeModeChange?: (mode: 'edit' | 'interact') => void;
  onResetPrototypePreview?: () => void;
  onPrototypeEvent?: CanvasProps['onPrototypeEvent'];
  visible: boolean;
  minimized: boolean;
  closed: boolean;
  floating: boolean;
  locked?: boolean;
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  document: FolioDocument | null;
  components: ComponentDefinition[];
  designTokens: DesignTokenCollection;
  assets?: readonly AssetReference[];
  editingComponent: ComponentDefinition | null;
  selectedNodeIds: string[];
  selectedComponentNodes: DesignNode[];
  toolId: CanvasToolId;
  toolOptions: CanvasToolOptions;
  zoom: number;
  pan: { x: number; y: number };
  canUndo: boolean;
  canRedo: boolean;
  recoveryStatus: ComponentRecoveryStatus;
  pendingOpenComponentName: string | null;
  hasPendingDeletion: boolean;
  showRetryCleanupButton: boolean;
  onPositionChange: (position: { x: number; y: number }) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  onFocus: () => void;
  onFocusMinimized: () => void;
  onHoverHint: () => void;
  onReloadRecoveredMaster: () => void;
  onKeepCurrentBuffer: () => void;
  onDiscardAndOpenPending: () => void;
  onOpenCleanupDialog: () => void;
  onSaveMaster: () => void;
  onSaveSelectionAsNew: () => void;
  onAlign: (alignment: Alignment) => void;
  onDistribute: (axis: DistributionAxis) => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomChange: (next: number | ((current: number) => number)) => void;
  onResetView?: () => void;
  onFitContent?: () => void;
  onResizeToContent?: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onToggleFloating: () => void;
  onToggleLocked?: () => void;
  onClose: () => void;
  onCloseMinimized: () => void;
  onChangeToolOptions: (patch: Partial<CanvasToolOptions>) => void;
  onPathfinder: (op: PathfinderOperation) => void;
  onConvertToPath: () => void;
  onFlip: (axis: 'horizontal' | 'vertical') => void;
  onRotate90: () => void;
  onSimplifyPath: () => void;
  onTogglePathClosed: () => void;
  onSelectTool: (nextTool: CanvasToolId) => void;
  onToolOperation: (operation: ValidatedToolOperation) => void;
  onToolOperationBatch: (operations: readonly ValidatedToolOperation[]) => void;
  onLayerDrop: (nodeIds: string[]) => void;
  onDropImageFiles?: (files: readonly File[], point: { x: number; y: number }) => void;
  onChangeBackground?: (background: string) => void;
  onResizeDocument?: (width: number, height: number) => void;
  studioActions?: StudioVectorActions;
  canvasContextMenuExtras?: Partial<CanvasContextMenuActions>;
  motionPaths?: readonly MotionPathBinding[];
  motionPathSpacingDotsByNodeId?: Readonly<Record<string, readonly MotionPathSpacingDot[]>>;
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onUpdateMotionPath?: (
    binding: MotionPathBinding,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  showMorphCorrespondence?: boolean;
  morphCorrespondenceMetaByNodeId?: Readonly<Record<string, MorphCorrespondenceMeta>>;
  onPickMorphStartVertex?: (nodeId: string, shiftDelta: number, vertexCount: number) => void;
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  animationClipCount?: number;
  onOpenAnimationWorkspace?: () => void;
}

export function ComponentCanvasWindow({
  prototypeCanvasVisible = false,
  prototypeCanvasToggleEnabled = false,
  onTogglePrototypeCanvas,
  onPanChange,
  prototypeCanvasOverlayProps,
  prototypeMode = 'edit',
  editingStateLabel = null,
  onPrototypeModeChange,
  onResetPrototypePreview,
  onPrototypeEvent,
  visible,
  minimized,
  closed,
  floating,
  locked = false,
  position,
  size,
  zIndex,
  document,
  components,
  designTokens,
  assets,
  editingComponent,
  selectedNodeIds,
  selectedComponentNodes,
  toolId,
  toolOptions,
  zoom,
  pan,
  canUndo,
  canRedo,
  recoveryStatus,
  pendingOpenComponentName,
  hasPendingDeletion,
  showRetryCleanupButton,
  onPositionChange,
  onSizeChange,
  onFocus,
  onFocusMinimized,
  onHoverHint,
  onReloadRecoveredMaster,
  onKeepCurrentBuffer,
  onDiscardAndOpenPending,
  onOpenCleanupDialog,
  onSaveMaster,
  onSaveSelectionAsNew,
  onAlign,
  onDistribute,
  onUndo,
  onRedo,
  onZoomChange,
  onResetView,
  onFitContent,
  onResizeToContent,
  onMinimize,
  onRestore,
  onToggleFloating,
  onToggleLocked,
  onClose,
  onCloseMinimized,
  onChangeToolOptions,
  onPathfinder,
  onConvertToPath,
  onFlip,
  onRotate90,
  onSimplifyPath,
  onTogglePathClosed,
  onSelectTool,
  onToolOperation,
  onToolOperationBatch,
  onLayerDrop,
  onDropImageFiles,
  onChangeBackground,
  onResizeDocument,
  studioActions,
  canvasContextMenuExtras,
  motionPaths,
  motionPathSpacingDotsByNodeId,
  selectedMotionPathPoint,
  onSelectMotionPathPoint,
  onUpdateMotionPath,
  showMorphCorrespondence,
  morphCorrespondenceMetaByNodeId,
  onPickMorphStartVertex,
  nodeOverrides,
  animationClipCount = 0,
  onOpenAnimationWorkspace,
}: ComponentCanvasWindowProps) {
  const safeDocument = normalizeCanvasDocument(document);
  const safeNodes = safeDocument?.nodes ?? [];
  const safeSelectedNodeIds = Array.isArray(selectedNodeIds) ? selectedNodeIds : [];
  const safeSelectedComponentNodes = Array.isArray(selectedComponentNodes) ? selectedComponentNodes : [];
  const mergedComponentContextMenuActions: CanvasContextMenuActions | undefined = studioActions
    ? {
        ...studioActions,
        onConvertToPath,
        onFlip,
        onChangeBackground,
        onResetView: onResetView ?? (() => onZoomChange(1)),
        onSaveAsComponent: onSaveSelectionAsNew,
        ...canvasContextMenuExtras,
      }
    : undefined;

  return (
    <>
      {visible && (
        <FloatingWindow
          as="main"
          id="component-canvas"
          className={`workspace component-canvas-window${floating ? ' canvas-floating' : ' component-canvas-docked'}`}
          minWidth={COMPONENT_CANVAS_WINDOW_MIN_WIDTH}
          floating={floating}
          draggable={floating && !locked}
          locked={locked}
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocus}
          onMouseEnter={onHoverHint}
        >
          <div class={`workspace-toolbar component-canvas-toolbar${floating && !locked ? ' workspace-toolbar-draggable' : ''}`}>
            <div class="breadcrumb">
              <StudioIcon name="componentCanvas" />
              <strong>{editingComponent ? editingComponent.name + ' · Master' : 'Component Canvas'}</strong>
            </div>
            {onPrototypeModeChange && (
              <div class="prototype-mode-controls component-prototype-mode-controls" role="group" aria-label="Prototype canvas mode">
                <button type="button" class={prototypeMode === 'edit' ? 'is-active' : ''} aria-pressed={prototypeMode === 'edit'} data-testid="component-prototype-edit-mode" onClick={() => onPrototypeModeChange('edit')}>Edit Mode</button>
                <button type="button" class={prototypeMode === 'interact' ? 'is-active' : ''} aria-pressed={prototypeMode === 'interact'} data-testid="component-prototype-interact-mode" onClick={() => onPrototypeModeChange('interact')}>Interact Mode</button>
                {prototypeMode === 'edit' && editingStateLabel && (
                  <span class="prototype-editing-state" data-testid="component-editing-state">Editing State: {editingStateLabel}</span>
                )}
                {prototypeMode === 'edit' && editingStateLabel && onResetPrototypePreview && (
                  <button type="button" data-testid="component-reset-prototype-state" onClick={onResetPrototypePreview}>Reset</button>
                )}
              </div>
            )}
            {recoveryStatus === 'missing' && (
              <span class="component-recovery-status" role="status">
                Master temporarily missing · local buffer preserved
              </span>
            )}
            {(recoveryStatus === 'returned' || recoveryStatus === 'conflict') && (
              <button
                type="button"
                class="component-recovery-action"
                disabled={hasPendingDeletion}
                onClick={onReloadRecoveredMaster}
              >
                Discard local edits and reload current master
              </button>
            )}
            {pendingOpenComponentName !== null && (
              <div class="component-recovery-panel" role="alert">
                <span>
                  Opening {pendingOpenComponentName} would replace the current local buffer.
                </span>
                <button type="button" class="component-recovery-action" onClick={onKeepCurrentBuffer}>
                  Keep current buffer
                </button>
                <button type="button" class="component-recovery-action" onClick={onDiscardAndOpenPending}>
                  Discard local edits and open requested master
                </button>
              </div>
            )}
            {showRetryCleanupButton && (
              <button type="button" class="component-recovery-action" onClick={onOpenCleanupDialog}>
                Retry durable Component Canvas cleanup
              </button>
            )}
            <div class="canvas-window-tools component-canvas-window-tools">
              {onOpenAnimationWorkspace && (
                <>
                <div
                  class="component-surface-switch"
                  role="group"
                  aria-label="Component workspace mode"
                  data-testid="component-surface-switch"
                >
                  <button
                    type="button"
                    class="component-surface-switch-btn is-active"
                    data-testid="component-switch-design-btn"
                    aria-pressed={true}
                    title="Active Component Design workspace"
                  >
                    <StudioIcon name="componentCanvas" />
                    <span>Design</span>
                  </button>
                  <button
                    type="button"
                    class="component-surface-switch-btn"
                    data-testid="component-switch-animation-btn"
                    aria-pressed={false}
                    title={
                      editingComponent
                        ? `Switch to Animation workspace for “${editingComponent.name}”`
                        : 'Open Component Animation workspace'
                    }
                    onClick={onOpenAnimationWorkspace}
                  >
                    <StudioIcon name="motion" />
                    <span>Animation</span>
                    {animationClipCount > 0 && (
                      <span class="component-surface-count">{animationClipCount}</span>
                    )}
                  </button>
                </div>
                <select
                  class="component-surface-switch-select"
                  data-testid="component-surface-switch-select"
                  aria-label="Component workspace"
                  value="design"
                  onChange={(event) => {
                    if (event.currentTarget.value === 'animation') onOpenAnimationWorkspace();
                  }}
                >
                  <option value="design">Design</option>
                  <option value="animation">Animation{animationClipCount > 0 ? ` (${animationClipCount})` : ''}</option>
                </select>
                </>
              )}
              <div class="workspace-tools component-canvas-create-tools" aria-label="Component actions">
                <button
                  type="button"
                  class="component-master-save-button"
                  title={editingComponent ? `Update master “${editingComponent.name}”` : 'Save Component Canvas as new component'}
                  aria-label={editingComponent ? `Update master ${editingComponent.name}` : 'Save Component Canvas as new component'}
                  disabled={!safeDocument || (!editingComponent && safeNodes.length === 0)}
                  onClick={onSaveMaster}
                >
                  <StudioIcon name="save" />
                </button>
                <button
                  type="button"
                  class="component-save-new-button"
                  title="Save selected layers as a new component"
                  aria-label="Save selected layers as a new component"
                  disabled={!safeDocument || safeSelectedComponentNodes.length === 0}
                  onClick={onSaveSelectionAsNew}
                >
                  <StudioIcon name="copyPlus" />
                </button>
              </div>
              <AlignmentTools
                selectedCount={safeSelectedNodeIds.length}
                onAlign={onAlign}
                onDistribute={onDistribute}
              />
              {safeDocument && onChangeBackground && (
                <div class="component-canvas-background-tools">
                  <CanvasBackgroundControl
                    background={safeDocument.background}
                    onChangeBackground={onChangeBackground}
                    scope="component"
                  />
                </div>
              )}
              <div class="workspace-tools component-canvas-history-tools" aria-label="History actions">
                <button class="history-button" title="Undo" disabled={!canUndo} onClick={onUndo}>
                  <StudioIcon name="undo" />
                </button>
                <button class="history-button" title="Redo" disabled={!canRedo} onClick={onRedo}>
                  <StudioIcon name="redo" />
                </button>
              </div>
              <div class="workspace-tools component-canvas-zoom-tools" aria-label="Canvas zoom actions">
                <span class="workspace-divider" />
                <button class="zoom-button" title="Zoom out" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'out'))}>
                  <StudioIcon name="minus" />
                </button>
                <button
                  type="button"
                  class="zoom-value"
                  title="Fit and center component artboard"
                  onClick={() => (onResetView ? onResetView() : onZoomChange(1))}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button class="zoom-button" title="Zoom in" onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'in'))}>
                  <StudioIcon name="plus" />
                </button>
                {onFitContent && (
                  <button
                    type="button"
                    class="zoom-fit-content-button"
                    data-testid="component-fit-content-btn"
                    title="Fit and center visible component content (without resizing artboard)"
                    aria-label="Fit Content"
                    onClick={onFitContent}
                  >
                    Fit Content
                  </button>
                )}
                {onResizeToContent && (
                  <button
                    type="button"
                    class="zoom-fit-content-button"
                    data-testid="component-resize-to-content-btn"
                    title="Resize component artboard tightly to visible content (with margin)"
                    aria-label="Resize Artboard to Content"
                    onClick={onResizeToContent}
                  >
                    Resize Artboard
                  </button>
                )}
              </div>
              <div class="workspace-window-controls" aria-label="Component Canvas window controls">
                {onToggleLocked && (
                  <button
                    type="button"
                    class={`window-control window-control-lock${locked ? ' is-locked' : ''}`}
                    data-testid="component-canvas-lock-btn"
                    title={locked ? 'Unlock Component Canvas panel size and position' : 'Lock Component Canvas panel size and position'}
                    aria-label={locked ? 'Unlock Component Canvas panel' : 'Lock Component Canvas panel'}
                    aria-pressed={locked}
                    onClick={onToggleLocked}
                  >
                    <StudioIcon name={locked ? 'lock' : 'unlock'} />
                  </button>
                )}
                <button
                  type="button"
                  class="window-control window-control-minimize"
                  title="Minimize Component Canvas"
                  aria-label="Minimize Component Canvas"
                  disabled={hasPendingDeletion}
                  onClick={onMinimize}
                />
                <button
                  type="button"
                  class="window-control"
                  title={locked ? 'Unlock panel to dock or float' : floating ? 'Dock Component Canvas' : 'Float Component Canvas'}
                  aria-label={floating ? 'Dock Component Canvas' : 'Float Component Canvas'}
                  aria-pressed={floating}
                  disabled={locked}
                  onClick={onToggleFloating}
                >
                  {floating ? '▣' : '□'}
                </button>
                <button
                  type="button"
                  class="window-control window-control-close"
                  title="Close Component Canvas window"
                  aria-label="Close Component Canvas window"
                  disabled={hasPendingDeletion}
                  onClick={onClose}
                >
                  ×
                </button>
              </div>
            </div>
          </div>
          <div class="canvas-workspace">
            <ToolOptionsBar
              workspace="component"
              toolId={toolId}
              toolOptions={toolOptions}
              selectedNodes={safeSelectedComponentNodes}
              designTokens={designTokens}
              onChangeOptions={onChangeToolOptions}
              onPathfinder={onPathfinder}
              onConvertToPath={onConvertToPath}
              onFlip={onFlip}
              onRotate90={onRotate90}
              onSimplifyPath={onSimplifyPath}
              onTogglePathClosed={onTogglePathClosed}
              onSelectTool={onSelectTool}
              studioActions={studioActions}
              trailingSlot={
                safeDocument && onResizeDocument ? (
                  <ComponentCanvasSizeControl
                    width={safeDocument.width}
                    height={safeDocument.height}
                    onResize={onResizeDocument}
                  />
                ) : undefined
              }
            />
            <div class="canvas-primary-stage">
            {safeDocument ? (
              <Canvas
                    prototypeMode={prototypeMode}
                    onPrototypeEvent={onPrototypeEvent}
                document={safeDocument}
                components={components}
                designTokens={designTokens}
                assets={assets}
                selectedNodeIds={safeSelectedNodeIds}
                toolId={toolId}
                workspace="component"
                toolOptions={toolOptions}
                zoom={zoom}
                pan={pan}
                onPanChange={onPanChange}
                workspaceOverlay={prototypeCanvasToggleEnabled && prototypeCanvasVisible && prototypeCanvasOverlayProps ? (
                  <PrototypeCanvasOverlay {...prototypeCanvasOverlayProps} zoom={zoom} pan={pan} onPanChange={onPanChange ?? (() => {})} onZoomChange={(next) => onZoomChange(next)} />
                ) : undefined}
                onToolOperation={onToolOperation}
                onToolOperationBatch={onToolOperationBatch}
                onLayerDrop={onLayerDrop}
                onDropImageFiles={onDropImageFiles}
                contextMenuActions={mergedComponentContextMenuActions}
                motionPaths={motionPaths}
                motionPathSpacingDotsByNodeId={motionPathSpacingDotsByNodeId}
                selectedMotionPathPoint={selectedMotionPathPoint}
                onSelectMotionPathPoint={onSelectMotionPathPoint}
                onUpdateMotionPath={onUpdateMotionPath}
                showMorphCorrespondence={showMorphCorrespondence}
                morphCorrespondenceMetaByNodeId={morphCorrespondenceMetaByNodeId}
                onPickMorphStartVertex={onPickMorphStartVertex}
                nodeOverrides={nodeOverrides}
              />
            ) : (
              <div class="component-canvas-empty" role="status">
                No active component document.
              </div>
            )}
            </div>
          </div>
        </FloatingWindow>
      )}

      {minimized && !closed && (
        <FloatingWindow
          as="div"
          id="component-canvas"
          className="canvas-minimized-window component-canvas-minimized"
          minimized
          draggable={!locked}
          locked={locked}
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocusMinimized}
        >
          <div class="canvas-minimized-titlebar">
            <StudioIcon name="componentCanvas" />
            <strong>Component Canvas</strong>
            <button type="button" class="minimized-restore-control" title="Restore Component Canvas" aria-label="Restore Component Canvas" onClick={onRestore} />
            <button type="button" title="Close Component Canvas" aria-label="Close Component Canvas" onClick={onCloseMinimized}>×</button>
          </div>
        </FloatingWindow>
      )}
      <PrototypeCanvasVisibilityPortal
        windowId="component-canvas"
        enabled={prototypeCanvasToggleEnabled && visible && !minimized && !closed}
        checked={prototypeCanvasVisible}
        onToggle={() => onTogglePrototypeCanvas?.()}
      />
    </>
  );
}

export interface NodeLogicWindowProps {
  leftSidebarPortalRef?: RefObject<HTMLDivElement>;
  rightSidebarPortalRef?: RefObject<HTMLDivElement>;
  visible: boolean;
  minimized: boolean;
  closed: boolean;
  floating: boolean;
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  project: FolioProject;
  activePageId: string;
  mainCommandClient: MainCanvasCommandClient;
  onNotice: (message: string) => void;
  onOpenLivePreview: (pageId?: string) => void;
  onToggleComponentNodeLogic?: (component: ComponentDefinition, enabled?: boolean) => void;
  focusRequest?: {
    readonly graphId: string;
    readonly nodeIds: readonly string[];
    readonly nonce: number;
  } | null;
  ownerContext?: NodeLogicOwnerContext | null;
  onOwnerContextChange?: (next: NodeLogicOwnerContext) => void;
  onOpenOwner?: (owner: NodeLogicOwnerContext) => void;
  onPositionChange: (position: { x: number; y: number }) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  onFocus: () => void;
  onHoverHint: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onToggleFloating: () => void;
  onClose: () => void;
  onCloseMinimized: () => void;
  onRuntimeSnapshotChange?: (
    snapshot: PrototypeRuntimeSnapshot | null,
    scope: 'page' | 'component' | 'project',
    targetId?: string,
  ) => void;
}

export function NodeLogicWindow({
  leftSidebarPortalRef,
  rightSidebarPortalRef,
  visible,
  minimized,
  closed,
  floating,
  position,
  size,
  zIndex,
  project,
  activePageId,
  mainCommandClient,
  onNotice,
  onOpenLivePreview,
  onToggleComponentNodeLogic,
  focusRequest = null,
  ownerContext = null,
  onOwnerContextChange,
  onOpenOwner,
  onPositionChange,
  onSizeChange,
  onFocus,
  onHoverHint,
  onMinimize,
  onRestore,
  onToggleFloating,
  onClose,
  onCloseMinimized,
  onRuntimeSnapshotChange,
}: NodeLogicWindowProps) {
  const [autoArrangeRequestNonce, setAutoArrangeRequestNonce] = useState(0);
  const [activeGraphNodeCount, setActiveGraphNodeCount] = useState<number | null>(null);
  const resolvedOwner: NodeLogicOwnerContext = ownerContext ?? { scope: 'page', pageId: activePageId };
  const ownerBreadcrumb = formatNodeLogicOwnerBreadcrumb(project, activePageId, resolvedOwner);
  const fallbackScopedGraph = resolveActiveLogicGraphForOwner(project.logicGraphs, resolvedOwner, null);
  const effectiveNodeCount = activeGraphNodeCount ?? (fallbackScopedGraph?.nodes.length ?? 0);

  return (
    <>
      {visible && (
        <FloatingWindow
          as="main"
          id="node-logic"
          className={`workspace node-logic-window${floating ? ' canvas-floating' : ' node-logic-docked'}`}
          floating={floating}
          draggable={floating}
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocus}
          onMouseEnter={onHoverHint}
        >
          <div class={`workspace-toolbar${floating ? ' workspace-toolbar-draggable' : ''}`}>
            <div class="breadcrumb" data-testid="node-logic-window-breadcrumb">
              <StudioIcon name="logicNodes" />
              <span>{ownerBreadcrumb.scopeLabel}</span>
              <span aria-hidden="true">&gt;</span>
              <span>{ownerBreadcrumb.ownerName}</span>
              <span aria-hidden="true">&gt;</span>
              <strong>Node Logic</strong>
            </div>
            <div class="canvas-window-tools">
              <button
                type="button"
                class="node-logic-header-action"
                title="Auto-arrange logic nodes into a clean flow layout"
                aria-label="Auto-Arrange"
                disabled={effectiveNodeCount === 0}
                onClick={() => setAutoArrangeRequestNonce((current) => current + 1)}
              >
                <StudioIcon name="autoArrange" />
                <span>Auto-Arrange</span>
              </button>
              <div class="workspace-window-controls" aria-label="Node Logic window controls">
                <button type="button" class="window-control window-control-minimize" title="Minimize Node Logic" aria-label="Minimize Node Logic" onClick={onMinimize} />
                <button
                  type="button"
                  class="window-control"
                  title={floating ? 'Dock Node Logic' : 'Float Node Logic'}
                  aria-label={floating ? 'Dock Node Logic' : 'Float Node Logic'}
                  aria-pressed={floating}
                  onClick={onToggleFloating}
                >
                  {floating ? '▣' : '□'}
                </button>
                <button type="button" class="window-control window-control-close" title="Close Node Logic window" aria-label="Close Node Logic window" onClick={onClose}>
                  ×
                </button>
              </div>
            </div>
          </div>
          <div class="node-logic-workspace">
            <Suspense
              fallback={(
                <div class="node-logic-empty" role="status" aria-live="polite">
                  <div class="node-logic-empty-icon"><StudioIcon name="logicNodes" /></div>
                  <span class="panel-kicker">VISUAL LOGIC</span>
                  <strong>Loading Node Logic…</strong>
                </div>
              )}
            >
              <LazyNodeLogicWorkspace
                project={project}
                activePageId={activePageId}
                ownerContext={resolvedOwner}
                onOwnerContextChange={onOwnerContextChange}
                onOpenOwner={onOpenOwner}
                mainCommandClient={mainCommandClient}
                onNotice={onNotice}
                onOpenLivePreview={onOpenLivePreview}
                onToggleComponentNodeLogic={onToggleComponentNodeLogic}
                focusRequest={focusRequest}
                autoArrangeRequestNonce={autoArrangeRequestNonce}
                onActiveGraphNodeCountChange={setActiveGraphNodeCount}
                leftSidebarPortalRef={leftSidebarPortalRef}
                rightSidebarPortalRef={rightSidebarPortalRef}
                onRuntimeSnapshotChange={onRuntimeSnapshotChange}
              />
            </Suspense>
          </div>
        </FloatingWindow>
      )}

      {minimized && !closed && (
        <FloatingWindow
          as="div"
          id="node-logic"
          className="canvas-minimized-window node-logic-minimized"
          minimized
          draggable={floating}
          position={position}
          size={size}
          zIndex={zIndex}
          onPositionChange={onPositionChange}
          onSizeChange={onSizeChange}
          onFocus={onFocus}
        >
          <div class="canvas-minimized-titlebar">
            <StudioIcon name="logicNodes" />
            <strong>Node Logic</strong>
            <button type="button" class="minimized-restore-control" title="Restore Node Logic" aria-label="Restore Node Logic" onClick={onRestore} />
            <button type="button" title="Close Node Logic" aria-label="Close Node Logic" onClick={onCloseMinimized}>×</button>
          </div>
        </FloatingWindow>
      )}
    </>
  );
}