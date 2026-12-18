import { lazy, Suspense } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  FolioPage,
  FolioProject,
  MotionPathBinding,
} from '../../core/document/types';
import type { MotionPathSpacingDot } from '../../core/document/pathStudio';
import type { CanvasToolId, CanvasToolOptions } from '../../core/tools/operationContract';
import { Canvas, type CanvasContextMenuActions } from '../../engines/canvas/Canvas';
import type { CanvasRigEditorProps } from '../../engines/canvas/BoneCanvasOverlay';
import type { MorphCorrespondenceMeta, MotionPathPointSelection } from '../../engines/canvas/MotionPathOverlay';
import type { ValidatedToolOperation } from '../../engines/canvas/geometryEngine';
import type { PrototypeNodeOverride } from '../../engines/prototype/runtime';
import { ComponentThumbnail } from '../ComponentThumbnail';
import { FloatingWindow } from '../FloatingWindow';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import { stepCanvasZoom } from './canvasViewState';
import { normalizeCanvasDocument } from './CanvasWindows';
import {
  DEFAULT_ANIMATION_TIMELINE_RATIO,
  MAX_ANIMATION_TIMELINE_RATIO,
  MIN_ANIMATION_TIMELINE_RATIO,
  clampAnimationTimelineRatio,
  formatAnimationWorkspaceBreadcrumb,
  getComponentAnimationSummary,
  resolveAnimationWorkspaceState,
  stepAnimationTimelineRatio,
} from './animationWorkspaceModel';
import type { StudioVectorActions } from './inspectorVectorHelpers';
import { StudioIcon } from './StudioIcon';
import type { ComponentRecoveryStatus } from './useComponentMasterLifecycle';
import type { MotionPlaybackController } from './useMotionPlayback';
import type { StateMachinePlaybackController } from './useStateMachinePlayback';
import { CharacterRuntimePanel } from './CharacterRuntimePanel';

const LazyMotionTimelinePanel = lazy(async () => {
  const mod = await import('./MotionTimelinePanel');
  return { default: mod.MotionTimelinePanel };
});

export interface AnimationWorkspaceWindowProps {
  visible: boolean;
  minimized: boolean;
  closed: boolean;
  floating: boolean;
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  components: readonly ComponentDefinition[];
  editingComponent: ComponentDefinition | null;
  componentProject: FolioProject;
  componentPage: FolioPage;
  componentCanvasDocument: FolioDocument | null;
  designTokens: DesignTokenCollection;
  assets?: readonly AssetReference[];
  selectedNodeIds: readonly string[];
  selectedComponentNodes: readonly DesignNode[];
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
  motion: MotionPlaybackController;
  stateMachine?: StateMachinePlaybackController;
  componentCommandClient: MainCanvasCommandClient;
  motionPaths?: readonly MotionPathBinding[];
  motionPathSpacingDotsByNodeId?: Readonly<Record<string, readonly MotionPathSpacingDot[]>>;
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onUpdateMotionPath?: (
    binding: MotionPathBinding,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  showMorphCorrespondence?: boolean;
  onToggleMorphCorrespondence?: () => void;
  morphCorrespondenceMetaByNodeId?: Readonly<Record<string, MorphCorrespondenceMeta>>;
  onPickMorphStartVertex?: (nodeId: string, shiftDelta: number, vertexCount: number) => void;
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  rigEditor?: CanvasRigEditorProps;
  onCreateNewRig?: () => void;
  studioActions?: StudioVectorActions;
  canvasContextMenuExtras?: Partial<CanvasContextMenuActions>;
  onSelectComponent: (component: ComponentDefinition) => void;
  onCreateNewComponent: () => void;
  onOpenComponentRack: () => void;
  onSwitchToDesign: () => void;
  onSaveMaster: () => void;
  onReloadRecoveredMaster: () => void;
  onKeepCurrentBuffer: () => void;
  onDiscardAndOpenPending: () => void;
  onOpenCleanupDialog: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomChange: (next: number | ((current: number) => number)) => void;
  onResetView?: () => void;
  onSelectTool: (nextTool: CanvasToolId) => void;
  onToolOperation: (operation: ValidatedToolOperation) => void;
  onToolOperationBatch: (operations: readonly ValidatedToolOperation[]) => void;
  onLayerDrop: (nodeIds: string[]) => void;
  onDropImageFiles?: (files: readonly File[], point: { x: number; y: number }) => void;
  onChangeBackground?: (background: string) => void;
  onOpenLivePreview: (pageId?: string) => void;
  onOpenMotionExport?: () => void;
  onPositionChange: (position: { x: number; y: number }) => void;
  onSizeChange: (size: { width: number; height: number }) => void;
  onFocus: () => void;
  onHoverHint: () => void;
  onMinimize: () => void;
  onRestore: () => void;
  onToggleFloating: () => void;
  onClose: () => void;
  onCloseMinimized: () => void;
  onNotice: (message: string) => void;
}

export function AnimationWorkspaceWindow({
  visible,
  minimized,
  closed,
  floating,
  position,
  size,
  zIndex,
  components,
  editingComponent,
  componentProject,
  componentPage,
  componentCanvasDocument,
  designTokens,
  assets,
  selectedNodeIds,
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
  motion,
  stateMachine,
  componentCommandClient,
  motionPaths,
  motionPathSpacingDotsByNodeId,
  selectedMotionPathPoint,
  onSelectMotionPathPoint,
  onUpdateMotionPath,
  showMorphCorrespondence,
  onToggleMorphCorrespondence,
  morphCorrespondenceMetaByNodeId,
  onPickMorphStartVertex,
  nodeOverrides,
  rigEditor,
  onCreateNewRig,
  studioActions,
  canvasContextMenuExtras,
  onSelectComponent,
  onCreateNewComponent,
  onOpenComponentRack,
  onSwitchToDesign,
  onSaveMaster,
  onReloadRecoveredMaster,
  onKeepCurrentBuffer,
  onDiscardAndOpenPending,
  onOpenCleanupDialog,
  onUndo,
  onRedo,
  onZoomChange,
  onResetView,
  onSelectTool,
  onToolOperation,
  onToolOperationBatch,
  onLayerDrop,
  onDropImageFiles,
  onChangeBackground,
  onOpenLivePreview,
  onOpenMotionExport,
  onPositionChange,
  onSizeChange,
  onFocus,
  onHoverHint,
  onMinimize,
  onRestore,
  onToggleFloating,
  onClose,
  onCloseMinimized,
  onNotice,
}: AnimationWorkspaceWindowProps) {
  const [timelineRatio, setTimelineRatio] = useState<number>(DEFAULT_ANIMATION_TIMELINE_RATIO);
  const [isResizingSplit, setIsResizingSplit] = useState<boolean>(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const characterRigId = stateMachine?.characterRigId ?? null;

  // Always reset to the unified 90:10 Stage:Timeline default whenever Animation Workspace opens.
  useEffect(() => {
    if (visible) {
      setTimelineRatio(DEFAULT_ANIMATION_TIMELINE_RATIO);
    }
  }, [visible]);

  const handleSplitPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const container = splitContainerRef.current;
    if (!container) return;
    event.preventDefault();
    setIsResizingSplit(true);

    const updateRatioFromClientY = (clientY: number) => {
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const rawRatio = (rect.bottom - clientY) / rect.height;
      setTimelineRatio(clampAnimationTimelineRatio(rawRatio));
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      updateRatioFromClientY(moveEvent.clientY);
    };

    const handlePointerUp = () => {
      setIsResizingSplit(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const handleSplitKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setTimelineRatio((current) => stepAnimationTimelineRatio(current, 'expand'));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setTimelineRatio((current) => stepAnimationTimelineRatio(current, 'shrink'));
    } else if (event.key === 'Home' || event.key === '0') {
      event.preventDefault();
      setTimelineRatio((current) => stepAnimationTimelineRatio(current, 'reset'));
    }
  };

  const timelinePercent = Math.round(timelineRatio * 1000) / 10;

  const safeDocument = normalizeCanvasDocument(componentCanvasDocument);
  const viewModel = resolveAnimationWorkspaceState(
    components,
    editingComponent,
    motion.pageClips,
    safeDocument?.nodes.length,
  );
  const breadcrumb = formatAnimationWorkspaceBreadcrumb(editingComponent);
  const safeSelectedNodeIds = Array.isArray(selectedNodeIds) ? [...selectedNodeIds] : [];
  const mergedContextMenuActions: CanvasContextMenuActions | undefined = studioActions
    ? {
        ...studioActions,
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
          id="animation-workspace"
          className={`workspace animation-workspace-window${floating ? ' canvas-floating' : ' animation-workspace-docked'}`}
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
          <div class={`workspace-toolbar animation-workspace-toolbar${floating ? ' workspace-toolbar-draggable' : ''}`}>
            <div class="animation-toolbar-left">
              <div class="breadcrumb" data-testid="animation-workspace-breadcrumb">
                <StudioIcon name="motion" />
                <span>{breadcrumb.scopeLabel}</span>
                <span aria-hidden="true">&gt;</span>
                <span>{breadcrumb.ownerName}</span>
                <span aria-hidden="true">&gt;</span>
                <strong>{breadcrumb.workspaceLabel}</strong>
              </div>

              <div
                class="component-surface-switch"
                role="group"
                aria-label="Component workspace mode"
                data-testid="animation-surface-switch"
              >
                <button
                  type="button"
                  class="component-surface-switch-btn"
                  data-testid="switch-to-component-design-btn"
                  aria-pressed={false}
                  title={
                    editingComponent
                      ? `Switch to Design (Component Canvas) for “${editingComponent.name}”`
                      : 'Open Component Canvas (Design)'
                  }
                  onClick={onSwitchToDesign}
                >
                  <StudioIcon name="componentCanvas" />
                  <span>Design</span>
                </button>
                <button
                  type="button"
                  class="component-surface-switch-btn is-active"
                  data-testid="switch-to-component-animation-btn"
                  aria-pressed={true}
                  title="Active Component Animation workspace"
                >
                  <StudioIcon name="motion" />
                  <span>Animation</span>
                </button>
              </div>

              {components.length > 0 && (
                <select
                  class="animation-component-switcher"
                  aria-label="Switch animated component"
                  data-testid="animation-component-switcher"
                  value={editingComponent?.id ?? ''}
                  onChange={(event) => {
                    const nextId = event.currentTarget.value;
                    const nextComponent = components.find((item) => item.id === nextId);
                    if (nextComponent) {
                      onSelectComponent(nextComponent);
                    }
                  }}
                >
                  {!editingComponent && (
                    <option value="">Choose a Component…</option>
                  )}
                  {components.map((component) => {
                    const count = component.id === editingComponent?.id
                      ? motion.pageClips.length
                      : (component.animations?.length ?? 0);
                    return (
                      <option key={component.id} value={component.id}>
                        {component.name} ({count} {count === 1 ? 'clip' : 'clips'})
                      </option>
                    );
                  })}
                </select>
              )}
            </div>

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

            <div class="canvas-window-tools">
              <button
                type="button"
                class="animation-rack-btn"
                data-testid="animation-open-component-rack-btn"
                title="Open Component Rack"
                onClick={onOpenComponentRack}
              >
                <StudioIcon name="rack" />
                <span>Rack</span>
              </button>

              {viewModel.canAnimate && (
                <>
                  <div class="workspace-tools">
                    <button
                      type="button"
                      class="history-button component-master-save-button"
                      title={editingComponent ? `Save master & animations for “${editingComponent.name}”` : 'Save Component Master'}
                      aria-label={editingComponent ? `Save master ${editingComponent.name}` : 'Save Component Master'}
                      disabled={!editingComponent}
                      onClick={onSaveMaster}
                    >
                      <StudioIcon name="save" />
                    </button>
                    <span class="workspace-divider" />
                    <button type="button" class="history-button" title="Undo" disabled={!canUndo} onClick={onUndo}>
                      <StudioIcon name="undo" />
                    </button>
                    <button type="button" class="history-button" title="Redo" disabled={!canRedo} onClick={onRedo}>
                      <StudioIcon name="redo" />
                    </button>
                    <span class="workspace-divider" />
                    <button
                      type="button"
                      class="zoom-button"
                      title="Zoom out"
                      onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'out'))}
                    >
                      <StudioIcon name="minus" />
                    </button>
                    <button
                      type="button"
                      class="zoom-value"
                      title="Fit and center component stage"
                      onClick={() => (onResetView ? onResetView() : onZoomChange(1))}
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <button
                      type="button"
                      class="zoom-button"
                      title="Zoom in"
                      onClick={() => onZoomChange((value) => stepCanvasZoom(value, 'in'))}
                    >
                      <StudioIcon name="plus" />
                    </button>
                  </div>
                </>
              )}

              <div class="workspace-window-controls" aria-label="Animation workspace window controls">
                <button
                  type="button"
                  class="window-control window-control-minimize"
                  title="Minimize Animation workspace"
                  aria-label="Minimize Animation workspace"
                  disabled={hasPendingDeletion}
                  onClick={onMinimize}
                />
                <button
                  type="button"
                  class="window-control"
                  title={floating ? 'Dock Animation workspace' : 'Float Animation workspace'}
                  aria-label={floating ? 'Dock Animation workspace' : 'Float Animation workspace'}
                  aria-pressed={floating}
                  onClick={onToggleFloating}
                >
                  {floating ? '▣' : '□'}
                </button>
                <button
                  type="button"
                  class="window-control window-control-close"
                  title="Close Animation workspace"
                  aria-label="Close Animation workspace"
                  disabled={hasPendingDeletion}
                  onClick={onClose}
                >
                  ×
                </button>
              </div>
            </div>
          </div>

          <div
            class="animation-workspace-body"
            data-testid="animation-workspace-body"
            data-animation-state={viewModel.stateKind}
          >
            {viewModel.stateKind === 'no-components' && (
              <div class="animation-empty-state" data-testid="animation-empty-no-components" role="region" aria-label="No components available">
                <div class="animation-empty-icon">
                  <StudioIcon name="motion" />
                </div>
                <span class="panel-kicker">COMPONENT ANIMATION</span>
                <h2 class="animation-empty-title">Create a Component to Start Animating</h2>
                <p class="animation-empty-copy">
                  In FOLIO, animations belong to Components. Create a new Component or save selected Canvas layers into the Component Rack first, then animate it here.
                </p>
                <div class="animation-empty-actions">
                  <button
                    type="button"
                    class="animation-primary-btn"
                    data-testid="animation-create-component-btn"
                    onClick={onCreateNewComponent}
                  >
                    <StudioIcon name="plus" />
                    <span>New Component</span>
                  </button>
                  <button
                    type="button"
                    class="animation-secondary-btn"
                    data-testid="animation-open-rack-empty-btn"
                    onClick={onOpenComponentRack}
                  >
                    <StudioIcon name="rack" />
                    <span>Open Component Rack</span>
                  </button>
                </div>
              </div>
            )}

            {viewModel.stateKind === 'no-active-component' && (
              <div class="animation-picker-state" data-testid="animation-empty-select-component" role="region" aria-label="Choose a component to animate">
                <div class="animation-picker-header">
                  <div class="animation-empty-icon">
                    <StudioIcon name="componentCanvas" />
                  </div>
                  <span class="panel-kicker">SELECT COMPONENT</span>
                  <h2 class="animation-empty-title">Choose a Component to Animate</h2>
                  <p class="animation-empty-copy">
                    Select any Component from your library to open its dedicated visual stage and Animation Timeline.
                  </p>
                </div>

                <div class="animation-component-picker-grid" data-testid="animation-component-picker-list">
                  {components.map((component) => {
                    const summary = getComponentAnimationSummary(component);
                    return (
                      <button
                        key={component.id}
                        type="button"
                        class="animation-component-picker-card"
                        data-testid={`animation-pick-component-${component.id}`}
                        onClick={() => onSelectComponent(component)}
                      >
                        <div class="animation-component-picker-thumb">
                          <ComponentThumbnail
                            component={component}
                            components={[...components]}
                            designTokens={designTokens}
                            assets={assets}
                          />
                        </div>
                        <div class="animation-component-picker-meta">
                          <strong>{component.name}</strong>
                          <span>
                            {component.document.nodes.length} layer{component.document.nodes.length === 1 ? '' : 's'}
                            {' · '}
                            {summary.label}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div class="animation-empty-actions">
                  <button
                    type="button"
                    class="animation-secondary-btn"
                    data-testid="animation-open-rack-picker-btn"
                    onClick={onOpenComponentRack}
                  >
                    <StudioIcon name="rack" />
                    <span>Open Component Rack</span>
                  </button>
                  <button
                    type="button"
                    class="animation-secondary-btn"
                    data-testid="animation-create-component-picker-btn"
                    onClick={onCreateNewComponent}
                  >
                    <StudioIcon name="plus" />
                    <span>New Component</span>
                  </button>
                </div>
              </div>
            )}

            {viewModel.canAnimate && editingComponent && (
              <div
                ref={splitContainerRef}
                class={`animation-workspace-split${isResizingSplit ? ' is-resizing-split' : ''}`}
                data-testid="animation-workspace-active"
                data-timeline-ratio={timelineRatio.toFixed(2)}
              >
                <section
                  class="animation-workspace-stage"
                  data-testid="animation-workspace-stage"
                  aria-label={`Animation stage for ${editingComponent.name}`}
                >
                  <div class="animation-stage-meta-bar">
                    <div class="animation-stage-meta-left">
                      <span class="animation-stage-badge">COMPONENT STAGE</span>
                      <strong class="animation-stage-name">{editingComponent.name}</strong>
                      <span class="animation-stage-dims">
                        {safeDocument ? `${Math.round(safeDocument.width)} × ${Math.round(safeDocument.height)}` : ''}
                        {' · '}
                        {viewModel.layerCount} layer{viewModel.layerCount === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div class="animation-stage-meta-right">
                      {viewModel.layerCount === 0 && (
                        <button
                          type="button"
                          class="animation-stage-inline-btn"
                          data-testid="animation-stage-go-design-btn"
                          onClick={onSwitchToDesign}
                        >
                          Add layers in Design →
                        </button>
                      )}
                      <span class="animation-stage-clip-pill" data-testid="animation-stage-clip-summary">
                        {stateMachine?.isLivePlaying && stateMachine.activeMachine && stateMachine.runtimeState
                          ? (() => {
                              const sm = stateMachine.activeMachine;
                              const rt = stateMachine.runtimeState;
                              const curId = rt.activeStateId ?? sm.defaultStateId;
                              const curName =
                                sm.states.find((s) => s.id === curId)?.name ?? curId;
                              const tr = rt.activeTransition;
                              const toName = tr
                                ? (sm.states.find((s) => s.id === tr.toStateId)?.name ?? tr.toStateId)
                                : null;
                              return rt.exited
                                ? `SM: ${sm.name} · Exited`
                                : tr && toName
                                  ? `SM: ${sm.name} · ${curName} → ${toName}`
                                  : `SM: ${sm.name} · ${curName}`;
                            })()
                          : motion.activeClip
                            ? `${motion.activeClip.name} · ${(motion.playheadMs / 1000).toFixed(2)}s / ${(motion.activeClip.durationMs / 1000).toFixed(2)}s`
                            : 'No animation clip yet'}
                      </span>
                    </div>
                  </div>

                  {characterRigId && stateMachine && (
                    <CharacterRuntimePanel controller={stateMachine} rigId={characterRigId} />
                  )}

                  {viewModel.stateKind === 'active-no-animations' && (
                    <div
                      class="animation-no-clips-banner"
                      data-testid="animation-no-clips-banner"
                      role="status"
                    >
                      <div class="animation-no-clips-copy">
                        <strong>“{editingComponent.name}” has no animations yet.</strong>
                        <span>
                          {viewModel.hasLayers
                            ? 'Create a clip or start from a motion preset to animate this Component.'
                            : 'Draw shapes on this stage (or switch to Design), then create your first animation clip.'}
                        </span>
                      </div>
                      <div class="animation-no-clips-actions">
                        <button
                          type="button"
                          class="animation-primary-btn is-compact"
                          data-testid="animation-empty-create-clip-btn"
                          onClick={motion.createNewClip}
                        >
                          <StudioIcon name="plus" />
                          <span>New Animation Clip</span>
                        </button>
                        {viewModel.hasLayers && (
                          <button
                            type="button"
                            class="animation-secondary-btn is-compact"
                            data-testid="animation-empty-preset-btn"
                            onClick={() => motion.applyPreset('hero-entrance')}
                          >
                            Apply Entrance Preset
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div class="animation-stage-canvas-host">
                    {safeDocument ? (
                      <Canvas
                        document={safeDocument}
                        components={[...components]}
                        designTokens={designTokens}
                        assets={assets}
                        selectedNodeIds={safeSelectedNodeIds}
                        toolId={toolId}
                        workspace="component"
                        toolOptions={toolOptions}
                        zoom={zoom}
                        pan={pan}
                        onToolOperation={onToolOperation}
                        onToolOperationBatch={onToolOperationBatch}
                        onLayerDrop={onLayerDrop}
                        onDropImageFiles={onDropImageFiles}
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
                        rigEditor={rigEditor}
                        animationTimeMs={motion.isPlaying || motion.previewActive ? motion.playheadMs : undefined}
                      />
                    ) : (
                      <div class="component-canvas-empty" role="status">
                        No active component document.
                      </div>
                    )}
                  </div>
                </section>

                <div
                  class={`animation-split-resizer${isResizingSplit ? ' is-dragging' : ''}`}
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize Animation Timeline"
                  aria-valuemin={Math.round(MIN_ANIMATION_TIMELINE_RATIO * 100)}
                  aria-valuemax={Math.round(MAX_ANIMATION_TIMELINE_RATIO * 100)}
                  aria-valuenow={Math.round(timelineRatio * 100)}
                  tabIndex={0}
                  title="Drag to resize Timeline (double-click or press Home to reset to 90:10)"
                  data-testid="animation-split-resizer"
                  onPointerDown={handleSplitPointerDown}
                  onKeyDown={handleSplitKeyDown}
                  onDblClick={() => setTimelineRatio(DEFAULT_ANIMATION_TIMELINE_RATIO)}
                >
                  <span class="animation-split-resizer-grip" aria-hidden="true" />
                </div>

                <section
                  class={`animation-workspace-timeline${timelineRatio <= 0.14 ? ' is-compact-timeline' : ''}`}
                  data-testid="animation-workspace-timeline"
                  aria-label={`Animation timeline for ${editingComponent.name}`}
                  style={{ flex: `0 0 ${timelinePercent}%` }}
                >
                  <Suspense
                    fallback={(
                      <div class="animation-timeline-loading" role="status" aria-live="polite">
                        Loading Animation Timeline…
                      </div>
                    )}
                  >
                    <LazyMotionTimelinePanel
                      workspaceScope="component"
                      activePage={componentPage}
                      pageClips={motion.pageClips}
                      activeClip={motion.activeClip}
                      components={components}
                      designTokens={designTokens}
                      customEasings={componentProject.customEasings}
                      selectedNodeIds={safeSelectedNodeIds}
                      playheadMs={motion.playheadMs}
                      isPlaying={motion.isPlaying}
                      previewActive={motion.previewActive}
                      autoKeyEnabled={motion.autoKeyEnabled}
                      onToggleAutoKey={motion.toggleAutoKey}
                      onSelectClip={motion.selectClip}
                      onCreateClip={motion.createNewClip}
                      onApplyPreset={motion.applyPreset}
                      onDeleteClip={motion.deleteActiveClip}
                      onUpdateClip={motion.updateClip}
                      onUpdateCustomEasings={motion.updateCustomEasings}
                      onTogglePlay={motion.togglePlay}
                      onStop={motion.stop}
                      onSeek={motion.seek}
                      onKeyframeSelected={() => motion.keyframeSelectedLayers()}
                      onKeyframePathMorph={() => motion.keyframeShapeMorph()}
                      onImportMorphFromComponent={(component, options) =>
                        motion.importShapeMorphFromComponent(component, designTokens, options)
                      }
                      onEditMorphPoints={(nodeId) => {
                        componentCommandClient.selectNodes([nodeId], 'Select shape to edit Morph points');
                        onSelectTool('direct-selection');
                        onNotice('Direct Selection (A) active — drag Bezier anchor points or handles, then click Recapture Shape.');
                      }}
                      onOpenLivePreview={onOpenLivePreview}
                      onOpenMotionExport={onOpenMotionExport}
                      onSelectCanvasNode={(nodeId) => {
                        componentCommandClient.selectNodes([nodeId], 'Select layer from Animation timeline');
                      }}
                      onFocusStudio={onFocus}
                      selectedMotionPathPoint={selectedMotionPathPoint}
                      onSelectMotionPathPoint={onSelectMotionPathPoint}
                      showMorphCorrespondence={showMorphCorrespondence}
                      onToggleMorphCorrespondence={onToggleMorphCorrespondence}
                      boneTimeline={
                        rigEditor
                          ? {
                              rigs: rigEditor.rigs,
                              selectedRigId: rigEditor.selectedRigId,
                              selectedBoneId: rigEditor.selectedBoneId,
                              activePosesByRigId: rigEditor.activePosesByRigId,
                              onSelectRigAndBone: rigEditor.onSelectBone,
                              onCreateNewRig: () => onCreateNewRig?.(),
                              onCommitEdit: (desc) => motion.commitTimelineEdit?.(desc),
                              onRecordBoneKeyframe: (rigId, boneId) => motion.recordBoneKeyframe?.(rigId, boneId),
                              onRecordRigKeyframe: (rigId) => motion.recordRigKeyframe?.(rigId),
                              onGoToStart: () => (motion.goToStart ? motion.goToStart() : motion.seek(0)),
                            }
                          : undefined
                      }
                      stateMachine={stateMachine}
                      onTimelineModeChange={(mode) => {
                        if (mode === 'state-machine') {
                          setTimelineRatio((current) => (current < 0.44 ? 0.48 : current));
                        }
                      }}
                      onClose={onClose}
                    />
                  </Suspense>
                </section>
              </div>
            )}
          </div>
        </FloatingWindow>
      )}

      {minimized && !closed && (
        <FloatingWindow
          as="div"
          id="animation-workspace"
          className="canvas-minimized-window animation-workspace-minimized"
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
            <StudioIcon name="motion" />
            <strong>{editingComponent ? `${editingComponent.name} · Animation` : 'Animation'}</strong>
            <button
              type="button"
              class="minimized-restore-control"
              title="Restore Animation workspace"
              aria-label="Restore Animation workspace"
              onClick={onRestore}
            />
            <button
              type="button"
              title="Close Animation workspace"
              aria-label="Close Animation workspace"
              onClick={onCloseMinimized}
            >
              ×
            </button>
          </div>
        </FloatingWindow>
      )}
    </>
  );
}
