import type { RefObject } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { buildVisualBoundsOptionsFromOverrides, computeResizeArtboardToContent } from './canvasViewState';
import type { AssetReference, FolioDocument, FolioPage, FolioProject, PrototypeScopeKind } from '../../core/document/types';
import type { NativeCommandEnvelope } from '../../core/commands/types';
import type { CanvasContextMenuActions } from '../../engines/canvas/Canvas';
import type { CanvasProps } from '../../engines/canvas/canvasTypes';
import type { EditorTarget } from '../editorContext';
import { stripUndefinedEntries, type MainCanvasCommandClient } from '../mainCanvasCommandClient';
import { getWindowZIndex, WINDOW_LAYERING } from '../windowManager';
const AnimationWorkspaceWindow = lazy(() =>
  import('./AnimationWorkspace').then((module) => ({ default: module.AnimationWorkspaceWindow })),
);
import { ComponentCanvasWindow, NodeLogicWindow } from './CanvasWindows';

const LazyPrototypeCanvasWorkspace = lazy(() => import('./PrototypeCanvasWorkspace').then((module) => ({ default: module.PrototypeCanvasWorkspace })));
const LazyPrototypeEdgeNodeLogicProjection = lazy(() => import('./PrototypeEdgeNodeLogicProjection').then((module) => ({ default: module.PrototypeEdgeNodeLogicProjection })));
import type { NodeLogicOwnerContext } from './nodeLogicGraphHelpers';
import type { CanvasPathStudioBridge } from './useCanvasPathStudioBridge';
import type { MotionPlaybackController } from './useMotionPlayback';
import type { StateMachinePlaybackController } from './useStateMachinePlayback';
import type { useComponentMasterLifecycle } from './useComponentMasterLifecycle';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { useLayerPanelController } from './useLayerPanelController';
import type { useQuickInteractionActions } from './useQuickInteractionActions';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { useWorkspaceMotionBridge } from './useWorkspaceMotionBridge';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { PrototypeNodeOverride, PrototypeRuntimeSnapshot } from '../../engines/prototype/runtime';
import type { RigEditorController } from './useRigEditorController';
import type { PrototypeScopeUiMemory } from './prototypeScopeUiMemory';

export interface WorkspaceSecondaryWindowsHostProps {
  project: FolioProject;
  activePageId: string;
  activeEditorId: EditorTarget;
  componentAssets?: readonly AssetReference[];
  nodeLogicOwnerContext?: NodeLogicOwnerContext | null;
  onNodeLogicOwnerContextChange?: (next: NodeLogicOwnerContext) => void;
  onOpenNodeLogicOwner?: (owner: NodeLogicOwnerContext) => void;
  componentProject: FolioProject;
  componentPage: FolioPage;
  componentDocument: FolioDocument | null;
  componentCanvasDocument: FolioDocument;
  componentSelectedNodeIds: string[];
  componentCanUndo: boolean;
  componentCanRedo: boolean;
  componentCanvasVisible: boolean;
  prototypeCanvasVisible: boolean;
  prototypeCanvasPreviewStateId?: string | null;
  prototypeCanvasUiMemory: PrototypeScopeUiMemory;
  onPrototypeCanvasUiMemoryChange: (scopeId: string, patch: Partial<PrototypeScopeUiMemory>) => void;
  onTogglePrototypeCanvas: () => void;
  onSelectPrototypeStatePreview?: (scopeId: string, stateId: string) => void;
  componentPrototypeMode?: 'edit' | 'interact';
  componentEditingStateLabel?: string | null;
  onComponentPrototypeModeChange?: (mode: 'edit' | 'interact') => void;
  onResetComponentPrototypePreview?: () => void;
  onComponentPrototypeEvent?: CanvasProps['onPrototypeEvent'];
  onComponentCanvasFocus?: () => void;
  nodeLogicVisible?: boolean;
  nodeLogicLeftSidebarPortalRef: RefObject<HTMLDivElement>;
  nodeLogicRightSidebarPortalRef: RefObject<HTMLDivElement>;
  animationWorkspaceVisible: boolean;
  pendingOpenComponentName: string | null;
  mainCommandClient: MainCanvasCommandClient;
  componentCommandClient: MainCanvasCommandClient;
  selectionSourceRef: { current: 'layers' | 'canvas' };
  windows: ReturnType<typeof useWorkspaceWindows>;
  toolShell: ReturnType<typeof useWorkspaceToolState>;
  designSystem: ReturnType<typeof useDesignSystemActions>;
  layers: ReturnType<typeof useLayerPanelController>;
  selectionActions: ReturnType<typeof useSelectionAndVectorActions>;
  componentMaster: ReturnType<typeof useComponentMasterLifecycle>;
  quickInteractions: ReturnType<typeof useQuickInteractionActions>;
  motion: MotionPlaybackController;
  stateMachine?: StateMachinePlaybackController;
  motionAutoKeyBridge: ReturnType<typeof useWorkspaceMotionBridge>['motionAutoKeyBridge'];
  pathStudio: CanvasPathStudioBridge;
  componentCanvasContextMenuExtras: Partial<CanvasContextMenuActions>;
  onSetActiveEditorId: (target: EditorTarget) => void;
  onInsertImageFiles: (
    files: readonly File[],
    targetEditor?: EditorTarget,
    dropPoint?: { x: number; y: number },
  ) => Promise<void>;
  onOpenAnimationWorkspace: () => void;
  onSwitchToComponentDesign: () => void;
  onOpenComponentRack: () => void;
  onOpenMotionExport: () => void;
  onNotice: (message: string) => void;
  componentNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  onRuntimeSnapshotChange?: (
    snapshot: PrototypeRuntimeSnapshot | null,
    scope: 'page' | 'component' | 'project',
    targetId?: string,
  ) => void;
  rigEditor?: RigEditorController;
}

export function WorkspaceSecondaryWindowsHost({
  project,
  activePageId,
  activeEditorId,
  componentAssets,
  nodeLogicOwnerContext = null,
  onNodeLogicOwnerContextChange,
  onOpenNodeLogicOwner,
  componentProject,
  componentPage,
  componentDocument,
  componentCanvasDocument,
  componentSelectedNodeIds,
  componentCanUndo,
  componentCanRedo,
  componentCanvasVisible,
  prototypeCanvasVisible,
  prototypeCanvasPreviewStateId,
  prototypeCanvasUiMemory,
  onPrototypeCanvasUiMemoryChange,
  onTogglePrototypeCanvas,
  onSelectPrototypeStatePreview,
  componentPrototypeMode = 'edit',
  componentEditingStateLabel = null,
  onComponentPrototypeModeChange,
  onResetComponentPrototypePreview,
  onComponentPrototypeEvent,
  onComponentCanvasFocus,
  nodeLogicVisible,
  nodeLogicLeftSidebarPortalRef,
  nodeLogicRightSidebarPortalRef,
  animationWorkspaceVisible,
  pendingOpenComponentName,
  mainCommandClient,
  componentCommandClient,
  selectionSourceRef,
  windows,
  toolShell,
  designSystem,
  layers,
  selectionActions,
  componentMaster,
  quickInteractions,
  motion,
  stateMachine,
  motionAutoKeyBridge,
  pathStudio,
  componentCanvasContextMenuExtras,
  onSetActiveEditorId,
  onInsertImageFiles,
  onOpenAnimationWorkspace,
  onSwitchToComponentDesign,
  onOpenComponentRack,
  onOpenMotionExport,
  onNotice,
  componentNodeOverrides,
  onRuntimeSnapshotChange,
  rigEditor,
}: WorkspaceSecondaryWindowsHostProps) {
  const [prototypeLogicEdgeId, setPrototypeLogicEdgeId] = useState<string | null>(null);
  const prototypeComponentOwner = activeEditorId === 'component' && componentMaster.editingComponent
    ? project.components.find((item) => item.id === componentMaster.editingComponent!.id)
    : undefined;
  const prototypePageOwner = project.pages.find((item) => item.id === activePageId);
  const prototypeOwner = prototypeComponentOwner ?? prototypePageOwner;
  const prototypeScopeKind: PrototypeScopeKind = prototypeComponentOwner ? 'component' : 'page';
  const prototypeOwnerId = prototypeOwner?.id ?? activePageId;
  const prototypeScope = prototypeOwner?.prototypeScope;
  const prototypeLogicEdge = prototypeLogicEdgeId ? prototypeScope?.transitions[prototypeLogicEdgeId] : undefined;

  useEffect(() => {
    if (!prototypeCanvasVisible || !prototypeLogicEdge?.customLogicPatch) setPrototypeLogicEdgeId(null);
  }, [prototypeCanvasVisible, prototypeOwnerId, prototypeLogicEdge?.customLogicPatch]);

  return (
    <>
      <div class="prototype-canvas-host-control">
        <button
          type="button"
          data-testid="prototype-canvas-toggle"
          aria-pressed={prototypeCanvasVisible}
          onClick={onTogglePrototypeCanvas}
        >
          {prototypeCanvasVisible ? 'Hide' : 'Show'} Prototype Canvas
        </button>
      </div>
      {prototypeCanvasVisible && (() => {
        const componentOwner = activeEditorId === 'component' && componentMaster.editingComponent
          ? project.components.find((item) => item.id === componentMaster.editingComponent!.id)
          : undefined;
        const pageOwner = project.pages.find((item) => item.id === activePageId);
        const owner = componentOwner ?? pageOwner;
        const scopeKind = componentOwner ? 'component' as const : 'page' as const;
        const ownerId = owner?.id ?? activePageId;
        const nodes = owner?.document.nodes.map((node) => ({
          id: node.id,
          name: node.name,
          type: node.type,
          supportsFill: 'style' in node && 'fill' in node.style,
        })) ?? [];
        return (
          <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading Prototype Canvas…</div>}>
            <LazyPrototypeCanvasWorkspace
              key={`${scopeKind}:${ownerId}`}
              scopeId={`${scopeKind}:${ownerId}`}
              scopeKind={scopeKind}
              ownerId={ownerId}
              scope={owner?.prototypeScope}
              previewStateId={prototypeCanvasPreviewStateId}
              uiMemory={prototypeCanvasUiMemory}
              onUiMemoryChange={(patch) => onPrototypeCanvasUiMemoryChange(`${scopeKind}:${ownerId}`, patch)}
              nodes={nodes}
              commandClient={mainCommandClient}
              onClose={onTogglePrototypeCanvas}
              onOpenCustomLogic={setPrototypeLogicEdgeId}
              onSelectStatePreview={(stateId) => onSelectPrototypeStatePreview?.(`${scopeKind}:${ownerId}`, stateId)}
            />
          </Suspense>
        );
      })()}
      {prototypeCanvasVisible && prototypeLogicEdgeId && prototypeLogicEdge?.customLogicPatch && (
        <Suspense fallback={<div class="prototype-edge-logic-loading" role="status">Loading Custom Logic editor…</div>}>
          <LazyPrototypeEdgeNodeLogicProjection
            project={project}
            activePageId={activePageId}
            scopeKind={prototypeScopeKind}
            ownerId={prototypeOwnerId}
            transitionId={prototypeLogicEdgeId}
            customLogicPatch={prototypeLogicEdge.customLogicPatch}
            commandClient={mainCommandClient}
            onUpdate={(customLogicPatch) => mainCommandClient.updatePrototypeScope(
              prototypeScopeKind,
              prototypeOwnerId,
              { type: 'transition.custom-logic.update', transitionId: prototypeLogicEdgeId, customLogicPatch },
              'Update edge Custom Logic',
            )}
            onDetach={() => mainCommandClient.updatePrototypeScope(
              prototypeScopeKind,
              prototypeOwnerId,
              { type: 'transition.custom-logic.detach', transitionId: prototypeLogicEdgeId },
              'Detach edge Custom Logic',
            )}
            onClose={() => setPrototypeLogicEdgeId(null)}
            onNotice={onNotice}
          />
        </Suspense>
      )}
      <ComponentCanvasWindow
        prototypeMode={componentPrototypeMode}
        editingStateLabel={componentEditingStateLabel}
        onPrototypeModeChange={onComponentPrototypeModeChange}
        onResetPrototypePreview={onResetComponentPrototypePreview}
        onPrototypeEvent={onComponentPrototypeEvent}
        visible={componentCanvasVisible}
        minimized={windows.componentCanvasMinimized}
        closed={windows.componentCanvasClosed}
        floating={windows.componentCanvasFloating}
        locked={windows.componentCanvasLocked}
        position={windows.componentCanvasPosition}
        size={windows.componentCanvasSize}
        zIndex={getWindowZIndex(windows.windowOrder, 'component-canvas')}
        document={componentCanvasDocument}
        components={project.components}
        designTokens={designSystem.designTokens}
        assets={componentAssets ?? project.assets}
        editingComponent={componentMaster.editingComponent}
        animationClipCount={
          componentMaster.editingComponent
            ? (componentProject.animations?.length ?? 0)
            : 0
        }
        onOpenAnimationWorkspace={onOpenAnimationWorkspace}
        selectedNodeIds={componentSelectedNodeIds}
        selectedComponentNodes={componentMaster.selectedComponentNodes}
        toolId={toolShell.workspaceTools.component}
        toolOptions={toolShell.toolOptions}
        zoom={windows.componentCanvasZoom}
        pan={windows.componentView.pan}
        canUndo={componentCanUndo}
        canRedo={componentCanRedo}
        recoveryStatus={componentMaster.componentRecoveryStatus}
        pendingOpenComponentName={pendingOpenComponentName}
        hasPendingDeletion={Boolean(componentMaster.pendingComponentDeletion)}
        showRetryCleanupButton={Boolean(
          componentMaster.pendingComponentDeletion
          && componentMaster.componentCleanupPending
          && !componentMaster.componentDeletionDialogOpen,
        )}
        onPositionChange={windows.setComponentCanvasPosition}
        onSizeChange={windows.setComponentCanvasSize}
        onFocus={() => {
          windows.focusWindow('component-canvas');
          onSetActiveEditorId('component');
          selectionSourceRef.current = 'canvas';
          onComponentCanvasFocus?.();
        }}
        onFocusMinimized={() => {
          windows.focusWindow('component-canvas');
          onSetActiveEditorId('component');
          onComponentCanvasFocus?.();
        }}
        onHoverHint={() =>
          toolShell.updateToolbarHint(
            'COMPONENT CANVAS',
            'Scroll to pan vertically; Shift + scroll to pan horizontally; Ctrl/Cmd + scroll to zoom at pointer.',
            ['SCROLL: PAN Y', 'SHIFT + SCROLL: PAN X', 'CTRL/CMD + SCROLL: ZOOM'],
          )
        }
        onReloadRecoveredMaster={componentMaster.reloadRecoveredComponentMaster}
        onKeepCurrentBuffer={componentMaster.keepCurrentComponentBuffer}
        onDiscardAndOpenPending={componentMaster.discardBufferAndOpenPendingMaster}
        onOpenCleanupDialog={() => componentMaster.setComponentDeletionDialogOpen(true)}
        onSaveMaster={componentMaster.saveComponentCanvasMaster}
        onSaveSelectionAsNew={() =>
          componentMaster.saveNodesAsComponent(componentMaster.selectedComponentNodes, componentDocument?.nodes ?? [])
        }
        onAlign={(alignment) => selectionActions.alignSelection(alignment, 'component')}
        onDistribute={(axis) => selectionActions.distributeSelection(axis, 'component')}
        onUndo={() => componentCommandClient.undo()}
        onRedo={() => componentCommandClient.redo()}
        onZoomChange={windows.setComponentCanvasZoom}
        onResetView={() =>
          windows.centerComponentCanvasView(componentDocument?.width ?? 420, componentDocument?.height ?? 280)
        }
        onFitContent={() => {
          const cssTransformsById: Record<string, string | undefined> = {};
          const transformOriginsById: Record<string, string | undefined> = {};
          if (componentNodeOverrides) {
            for (const [id, ov] of Object.entries(componentNodeOverrides)) {
              if (ov?.transform) cssTransformsById[id] = ov.transform;
              if (ov?.transformOrigin) transformOriginsById[id] = ov.transformOrigin;
            }
          }
          windows.fitComponentCanvasContent(componentCanvasDocument ?? componentDocument, {
            components: project.components,
            cssTransformsById,
            transformOriginsById: transformOriginsById as Parameters<
              typeof windows.fitComponentCanvasContent
            >[1] extends { transformOriginsById?: infer T }
              ? T
              : never,
          });
        }}
        onResizeToContent={() => {
          // Never bake an evaluated animation/playhead document into the canonical Component AST.
          const doc = componentDocument;
          if (!doc) return;
          const plan = computeResizeArtboardToContent(doc, {
            ...buildVisualBoundsOptionsFromOverrides(componentNodeOverrides, project.components),
            margin: 24,
          });
          if (!plan) return;
          if (plan.exceedsMaximum) {
            onNotice('Component content exceeds the 8192 px artboard limit. Resize was not applied to avoid clipping.');
            return;
          }

          const description = 'Resize component artboard to content';
          const transactionId = globalThis.crypto?.randomUUID?.() ?? `component-artboard-resize-${Date.now()}`;
          const target = { kind: 'document' as const, address: componentCommandClient.getActiveAstView().address };
          const commands: NativeCommandEnvelope<string, unknown>[] = [];
          if (plan.offsetX !== 0 || plan.offsetY !== 0) {
            // node.update-many accepts at most 200 complete nodes; chunks stay in one atomic transaction.
            for (let start=0;start<plan.nodes.length;start+=200) {
              commands.push(componentCommandClient.createEnvelope(
                'node.update-many', target,
                { nodes: plan.nodes.slice(start,start+200).map(node=>stripUndefinedEntries(node)) },
                description, transactionId,
              ));
            }
          }
          commands.push(componentCommandClient.createEnvelope(
            'document.set-size', target, { width: plan.width, height: plan.height }, description, transactionId,
          ));
          const result=componentCommandClient.executeTransaction(commands);
          if(result.status==='applied')windows.centerComponentCanvasView(plan.width,plan.height);
        }}
        onMinimize={() => {
          windows.setComponentCanvasMinimized(true);
          onSetActiveEditorId('main');
          if (!windows.canvasClosed && !windows.canvasMinimized) windows.focusWindow('main-canvas');
        }}
        onRestore={() => {
          windows.setComponentCanvasMinimized(false);
          onSetActiveEditorId('component');
          windows.focusWindow('component-canvas');
        }}
        onToggleFloating={() =>
          windows.setComponentCanvasWindowMode(windows.componentCanvasFloating ? 'docked' : 'floating')
        }
        onToggleLocked={() =>
          windows.setComponentCanvasLocked((prev) => !prev)
        }
        onClose={() => {
          windows.setComponentCanvasClosed(true);
          windows.setComponentCanvasMinimized(false);
          windows.setComponentCanvasWindowMode('docked');
          onSetActiveEditorId('main');
          if (!windows.canvasClosed && !windows.canvasMinimized) windows.focusWindow('main-canvas');
        }}
        onCloseMinimized={() => {
          windows.setComponentCanvasClosed(true);
          windows.setComponentCanvasMinimized(false);
        }}
        onChangeToolOptions={toolShell.updateToolOptions}
        onPathfinder={(op) => selectionActions.handlePathfinder('component', op)}
        onConvertToPath={() => selectionActions.handleConvertToPath('component')}
        onFlip={(axis) => selectionActions.handleFlipSelection('component', axis)}
        onRotate90={() => selectionActions.handleRotate90('component')}
        onSimplifyPath={() => selectionActions.handleSimplifyPath('component')}
        onTogglePathClosed={() => selectionActions.handleTogglePathClosed('component')}
        onSelectTool={(nextTool) => toolShell.chooseCanvasTool(nextTool, 'component')}
        onToolOperation={(operation) => motionAutoKeyBridge.executeComponentToolOperations([operation])}
        onToolOperationBatch={(operations) => motionAutoKeyBridge.executeComponentToolOperations(operations)}
        onLayerDrop={(nodeIds) => layers.dropLayersOnCanvas(nodeIds, 'component')}
        onDropImageFiles={(files, point) => { void onInsertImageFiles(files, 'component', point); }}
        onChangeBackground={(background) => { componentCommandClient.setDocumentBackground(background); }}
        onResizeDocument={(width, height) => {
          const res = componentCommandClient.setDocumentSize(width, height, 'Resize component canvas');
          if (res.status === 'applied') windows.centerComponentCanvasView(width, height);
        }}
        studioActions={selectionActions.createStudioActionsForTarget('component')}
        canvasContextMenuExtras={componentCanvasContextMenuExtras}
        motionPaths={activeEditorId === 'component' ? pathStudio.activeCanvasMotionPaths : undefined}
        motionPathSpacingDotsByNodeId={activeEditorId === 'component' ? pathStudio.motionPathSpacingDotsByNodeId : undefined}
        selectedMotionPathPoint={activeEditorId === 'component' ? pathStudio.selectedMotionPathPoint : null}
        onSelectMotionPathPoint={pathStudio.setSelectedMotionPathPoint}
        onUpdateMotionPath={activeEditorId === 'component' ? pathStudio.handleUpdateCanvasMotionPath : undefined}
        showMorphCorrespondence={activeEditorId === 'component' && motion.isMotionSurfaceActive && pathStudio.showMorphCorrespondence}
        morphCorrespondenceMetaByNodeId={activeEditorId === 'component' ? pathStudio.morphCorrespondenceMetaByNodeId : undefined}
        onPickMorphStartVertex={activeEditorId === 'component' && motion.isMotionSurfaceActive ? pathStudio.handlePickMorphStartVertex : undefined}
        nodeOverrides={componentNodeOverrides}
      />

      <NodeLogicWindow
        visible={nodeLogicVisible ?? (!windows.nodeLogicClosed && !windows.nodeLogicMinimized)}
        minimized={windows.nodeLogicMinimized}
        closed={windows.nodeLogicClosed}
        floating={windows.nodeLogicFloating}
        position={windows.nodeLogicPosition}
        size={windows.nodeLogicSize}
        zIndex={getWindowZIndex(windows.windowOrder, 'node-logic')}
        leftSidebarPortalRef={nodeLogicLeftSidebarPortalRef}
        rightSidebarPortalRef={nodeLogicRightSidebarPortalRef}
        project={project}
        activePageId={activePageId}
        mainCommandClient={mainCommandClient}
        onNotice={onNotice}
        onOpenLivePreview={toolShell.openLivePreviewForPage}
        onToggleComponentNodeLogic={designSystem.toggleComponentNodeLogic}
        focusRequest={quickInteractions.nodeLogicFocusRequest}
        ownerContext={nodeLogicOwnerContext}
        onOwnerContextChange={onNodeLogicOwnerContextChange}
        onOpenOwner={onOpenNodeLogicOwner}
        onPositionChange={windows.setNodeLogicPosition}
        onSizeChange={windows.setNodeLogicSize}
        onFocus={() => {
          windows.focusWindow('node-logic');
          if (nodeLogicOwnerContext?.scope !== 'component') {
            onSetActiveEditorId('main');
          }
        }}
        onHoverHint={() =>
          toolShell.updateToolbarHint(
            'NODE LOGIC',
            'Build interactive event, state, logic, and action flows connected to Live Preview.',
          )
        }
        onMinimize={() => windows.setNodeLogicMinimized(true)}
        onRestore={() => {
          windows.setNodeLogicMinimized(false);
          if (nodeLogicOwnerContext?.scope !== 'component') {
            onSetActiveEditorId('main');
          }
          windows.focusWindow('node-logic');
        }}
        onToggleFloating={() =>
          windows.setNodeLogicWindowMode(windows.nodeLogicFloating ? 'docked' : 'floating')
        }
        onClose={() => {
          windows.setNodeLogicClosed(true);
          windows.setNodeLogicMinimized(false);
          windows.setNodeLogicWindowMode('docked');
        }}
        onCloseMinimized={() => {
          windows.setNodeLogicClosed(true);
          windows.setNodeLogicMinimized(false);
        }}
        onRuntimeSnapshotChange={onRuntimeSnapshotChange}
      />

      {!windows.animationWorkspaceClosed && (
      <Suspense fallback={<div class="panel-loading" role="status" aria-live="polite">Loading Animation Workspace…</div>}>
      <AnimationWorkspaceWindow
        visible={animationWorkspaceVisible}
        minimized={windows.animationWorkspaceMinimized}
        closed={windows.animationWorkspaceClosed}
        floating={windows.animationWorkspaceFloating}
        position={windows.animationWorkspacePosition}
        size={windows.animationWorkspaceSize}
        zIndex={
          windows.animationWorkspaceFloating
            ? WINDOW_LAYERING.floatingWindowBase + windows.windowOrder.length + 1
            : WINDOW_LAYERING.dockedWorkspace
        }
        components={project.components}
        editingComponent={componentMaster.editingComponent}
        componentProject={componentProject}
        componentPage={componentPage}
        componentCanvasDocument={componentCanvasDocument}
        designTokens={designSystem.designTokens}
        assets={componentAssets ?? project.assets}
        selectedNodeIds={componentSelectedNodeIds}
        selectedComponentNodes={componentMaster.selectedComponentNodes}
        toolId={toolShell.animationTools.component}
        toolOptions={toolShell.toolOptions}
        zoom={windows.componentCanvasZoom}
        pan={windows.componentView.pan}
        canUndo={componentCanUndo}
        canRedo={componentCanRedo}
        recoveryStatus={componentMaster.componentRecoveryStatus}
        pendingOpenComponentName={pendingOpenComponentName}
        hasPendingDeletion={Boolean(componentMaster.pendingComponentDeletion)}
        showRetryCleanupButton={Boolean(
          componentMaster.pendingComponentDeletion
          && componentMaster.componentCleanupPending
          && !componentMaster.componentDeletionDialogOpen,
        )}
        motion={motion}
        stateMachine={stateMachine}
        componentCommandClient={componentCommandClient}
        motionPaths={pathStudio.activeCanvasMotionPaths}
        motionPathSpacingDotsByNodeId={pathStudio.motionPathSpacingDotsByNodeId}
        selectedMotionPathPoint={pathStudio.selectedMotionPathPoint}
        onSelectMotionPathPoint={pathStudio.setSelectedMotionPathPoint}
        onUpdateMotionPath={pathStudio.handleUpdateCanvasMotionPath}
        showMorphCorrespondence={motion.isMotionSurfaceActive && pathStudio.showMorphCorrespondence}
        onToggleMorphCorrespondence={pathStudio.toggleMorphCorrespondence}
        morphCorrespondenceMetaByNodeId={pathStudio.morphCorrespondenceMetaByNodeId}
        onPickMorphStartVertex={motion.isMotionSurfaceActive ? pathStudio.handlePickMorphStartVertex : undefined}
        nodeOverrides={componentNodeOverrides}
        rigEditor={rigEditor?.componentCanvasRigEditorProps}
        onCreateNewRig={rigEditor ? () => rigEditor.createNewRig('component') : undefined}
        studioActions={selectionActions.createStudioActionsForTarget('component')}
        canvasContextMenuExtras={componentCanvasContextMenuExtras}
        onSelectComponent={(component) => {
          componentMaster.openComponentAnimation(component);
        }}
        onCreateNewComponent={() => {
          componentMaster.createNewMasterComponent({ targetSurface: 'animation' });
        }}
        onOpenComponentRack={onOpenComponentRack}
        onSwitchToDesign={onSwitchToComponentDesign}
        onSaveMaster={componentMaster.saveComponentCanvasMaster}
        onReloadRecoveredMaster={componentMaster.reloadRecoveredComponentMaster}
        onKeepCurrentBuffer={componentMaster.keepCurrentComponentBuffer}
        onDiscardAndOpenPending={componentMaster.discardBufferAndOpenPendingMaster}
        onOpenCleanupDialog={() => componentMaster.setComponentDeletionDialogOpen(true)}
        onUndo={() => componentCommandClient.undo()}
        onRedo={() => componentCommandClient.redo()}
        onZoomChange={windows.setComponentCanvasZoom}
        onResetView={() =>
          windows.centerComponentCanvasView(componentDocument?.width ?? 420, componentDocument?.height ?? 280)
        }
        onSelectTool={(nextTool) => toolShell.chooseCanvasTool(nextTool, 'component')}
        onToolOperation={(operation) => motionAutoKeyBridge.executeComponentToolOperations([operation])}
        onToolOperationBatch={(operations) => motionAutoKeyBridge.executeComponentToolOperations(operations)}
        onLayerDrop={(nodeIds) => layers.dropLayersOnCanvas(nodeIds, 'component')}
        onDropImageFiles={(files, point) => { void onInsertImageFiles(files, 'component', point); }}
        onChangeBackground={(background) => { componentCommandClient.setDocumentBackground(background); }}
        onOpenLivePreview={toolShell.openLivePreviewForPage}
        onOpenMotionExport={onOpenMotionExport}
        onPositionChange={windows.setAnimationWorkspacePosition}
        onSizeChange={windows.setAnimationWorkspaceSize}
        onFocus={() => {
          windows.focusAnimationWorkspace();
          if (componentMaster.editingComponent) {
            onSetActiveEditorId('component');
          }
          selectionSourceRef.current = 'canvas';
        }}
        onHoverHint={() =>
          toolShell.updateToolbarHint(
            'COMPONENT ANIMATION',
            'Animate the active Component directly. Every clip is stored inside its Component definition.',
            ['SPACE: PLAY / PAUSE', 'K: KEYFRAME SELECTED', 'SWITCH DESIGN ↔ ANIMATION'],
          )
        }
        onMinimize={() => {
          motion.pause();
          stateMachine?.stopLivePlay();
          windows.setAnimationWorkspaceMinimized(true);
          onSetActiveEditorId('main');
          if (!windows.canvasClosed && !windows.canvasMinimized) windows.focusWindow('main-canvas');
        }}
        onRestore={() => {
          windows.setAnimationWorkspaceMinimized(false);
          if (componentMaster.editingComponent) {
            onSetActiveEditorId('component');
          }
        }}
        onToggleFloating={() =>
          windows.setAnimationWorkspaceWindowMode(windows.animationWorkspaceFloating ? 'docked' : 'floating')
        }
        onClose={() => {
          motion.pause();
          motion.exitPreview();
          stateMachine?.stopLivePlay();
          windows.closeAnimationWorkspace();
        }}
        onCloseMinimized={() => {
          motion.pause();
          motion.exitPreview();
          stateMachine?.stopLivePlay();
          windows.closeAnimationWorkspace();
        }}
        onNotice={onNotice}
      />
      </Suspense>
      )}
    </>
  );
}
