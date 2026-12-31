import type { getActiveDocument } from '../../core/document/project';
import { runAbortFirstUndoRedo } from '../../engines/canvas/gestureSessionGate';
import type { EditorTarget, getActiveEditorContext } from '../editorContext';
import type { useWorkspaceStores } from '../useWorkspaceStores';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { useWorkspaceMotionBridge } from './useWorkspaceMotionBridge';
import type { useWorkspaceDerivedActions } from './useWorkspaceDerivedActions';
import type { useLayerPanelController } from './useLayerPanelController';
import type { useMediaAndFontsLifecycle } from './useMediaAndFontsLifecycle';
import type { CanvasPathStudioBridge } from './useCanvasPathStudioBridge';
import type { PrototypeCanvasWorkspaceBridge } from './usePrototypeCanvasWorkspaceBridge';
import type { RigEditorController } from './useRigEditorController';
import type { DocumentRigPoseInput } from '../../core/document/types';
import { getWindowZIndex } from '../windowManager';
import { MainCanvasWindow } from './CanvasWindows';
import { buildMainPageRigDockProps } from './useWorkspaceMotionBridge';

type Stores = ReturnType<typeof useWorkspaceStores>;
type Windows = ReturnType<typeof useWorkspaceWindows>;
type ToolShell = ReturnType<typeof useWorkspaceToolState>;
type DesignSystem = ReturnType<typeof useDesignSystemActions>;
type SelectionActions = ReturnType<typeof useSelectionAndVectorActions>;
type MotionBridge = ReturnType<typeof useWorkspaceMotionBridge>;
type DerivedActions = ReturnType<typeof useWorkspaceDerivedActions>;
type Layers = ReturnType<typeof useLayerPanelController>;

export interface WorkspaceMainCanvasHostProps {
  mainCanvasVisible: boolean;
  windows: Windows;
  layers: Layers;
  onNotice: (message: string) => void;
  state: Stores['state'];
  designSystem: DesignSystem;
  activeDocument: ReturnType<typeof getActiveDocument>;
  pageRigModeActive: boolean;
  toolShell: ToolShell;
  focusedEditor: ReturnType<typeof getActiveEditorContext>;
  focusedCommandClient: ReturnType<Stores['getCommandClient']>;
  selectionActions: SelectionActions;
  motionAutoKeyBridge: MotionBridge['motionAutoKeyBridge'];
  handleInsertImageFiles: ReturnType<typeof useMediaAndFontsLifecycle>['handleInsertImageFiles'];
  effectiveMainAnimationTimeMs: MotionBridge['effectiveMainAnimationTimeMs'];
  hasAnimatedComponentsOnMain: MotionBridge['hasAnimatedComponentsOnMain'];
  componentAnimPlaying: MotionBridge['componentAnimPlaying'];
  toggleComponentAnimPlaying: MotionBridge['toggleComponentAnimPlaying'];
  mainCanvasContextMenuExtras: DerivedActions['mainCanvasContextMenuExtras'];
  activeEditorId: EditorTarget;
  pathStudio: CanvasPathStudioBridge;
  prototypeBridge: PrototypeCanvasWorkspaceBridge;
  activePageId: string;
  mainCommandClient: Stores['mainCommandClient'];
  rigEditor: RigEditorController;
  mainCanvasDocument: MotionBridge['mainCanvasDocument'];
  mainRigPosesByRigId: DocumentRigPoseInput;
  motion: MotionBridge['motion'];
  stateMachine: MotionBridge['stateMachine'];
  onFocus: () => void;
  onFocusMinimized: () => void;
  onFocusStudio: () => void;
}

export function WorkspaceMainCanvasHost({
  mainCanvasVisible,
  windows,
  layers,
  onNotice,
  state,
  designSystem,
  activeDocument,
  pageRigModeActive,
  toolShell,
  focusedEditor,
  focusedCommandClient,
  selectionActions,
  motionAutoKeyBridge,
  handleInsertImageFiles,
  effectiveMainAnimationTimeMs,
  hasAnimatedComponentsOnMain,
  componentAnimPlaying,
  toggleComponentAnimPlaying,
  mainCanvasContextMenuExtras,
  activeEditorId,
  pathStudio,
  prototypeBridge,
  activePageId,
  mainCommandClient,
  rigEditor,
  mainCanvasDocument,
  mainRigPosesByRigId,
  motion,
  stateMachine,
  onFocus,
  onFocusMinimized,
  onFocusStudio,
}: WorkspaceMainCanvasHostProps) {
  return (
      <MainCanvasWindow
        visible={mainCanvasVisible}
        minimized={windows.canvasMinimized}
        closed={windows.canvasClosed}
        floating={windows.canvasFloating}
        position={windows.canvasPosition}
        size={windows.canvasSize}
        zIndex={getWindowZIndex(windows.windowOrder, 'main-canvas')}
        document={mainCanvasDocument}
        components={state.project.components}
        designTokens={designSystem.designTokens}
        assets={state.project.assets}
        activeBreakpoint={designSystem.activeBreakpoint}
        onChangeBreakpoint={designSystem.setActiveBreakpoint}
        selectedNodeIds={state.selectedNodeIds}
        selectedNodes={activeDocument.nodes.filter((node) => state.selectedNodeIds.includes(node.id))}
        toolId={pageRigModeActive ? toolShell.animationTools.main : toolShell.workspaceTools.main}
        toolOptions={toolShell.toolOptions}
        zoom={windows.zoom}
        pan={windows.mainView.pan}
        canUndo={focusedEditor.state.past.length > 0}
        canRedo={focusedEditor.state.future.length > 0}
        onPositionChange={windows.setCanvasPosition}
        onSizeChange={windows.setCanvasSize}
        onFocus={onFocus}
        onFocusMinimized={onFocusMinimized}
        onHoverHint={() => toolShell.updateToolbarHint('CANVAS', 'Scroll to pan vertically; Shift + scroll to pan horizontally; Ctrl/Cmd + scroll to zoom at pointer.', ['SCROLL: PAN Y', 'SHIFT + SCROLL: PAN X', 'CTRL/CMD + SCROLL: ZOOM'])}
        onAlign={(alignment) => selectionActions.alignSelection(alignment, 'main')}
        onDistribute={(axis) => selectionActions.distributeSelection(axis, 'main')}
        onUndo={() => runAbortFirstUndoRedo('undo', () => focusedCommandClient.undo())}
        onRedo={() => runAbortFirstUndoRedo('redo', () => focusedCommandClient.redo())}
        onZoomChange={windows.setZoom}
        onPanChange={windows.setMainPan}
        onResetView={windows.resetMainView}
        onMinimize={() => windows.setCanvasMinimized(true)}
        onRestore={() => windows.setCanvasMinimized(false)}
        onToggleFloating={() => windows.setCanvasWindowMode(windows.canvasFloating ? 'docked' : 'floating')}
        onClose={() => { windows.setCanvasClosed(true); windows.setCanvasMinimized(false); windows.setCanvasWindowMode('docked'); }}
        onCloseMinimized={() => { windows.setCanvasClosed(true); windows.setCanvasMinimized(false); }}
        onChangeToolOptions={toolShell.updateToolOptions}
        onPathfinder={(op) => selectionActions.handlePathfinder('main', op)}
        onConvertToPath={() => selectionActions.handleConvertToPath('main')}
        onFlip={(axis) => selectionActions.handleFlipSelection('main', axis)}
        onRotate90={() => selectionActions.handleRotate90('main')}
        onSimplifyPath={() => selectionActions.handleSimplifyPath('main')}
        onTogglePathClosed={() => selectionActions.handleTogglePathClosed('main')}
        onSelectTool={(nextTool) => toolShell.chooseCanvasTool(nextTool, 'main')}
        onToolOperation={(operation) => motionAutoKeyBridge.executeMainToolOperations([operation])}
        onToolOperationBatch={(operations) => motionAutoKeyBridge.executeMainToolOperations(operations)}
        onLayerDrop={(nodeIds) => layers.dropLayersOnCanvas(nodeIds, 'main')}
        onDropImageFiles={(files, point) => { void handleInsertImageFiles(files, 'main', point); }}
        onChangeBackground={(background) => { mainCommandClient.setDocumentBackground(background); }}
        onUpdateDocumentHeight={(patch, options) => {
          mainCommandClient.setDocumentHeightConfig(
            { ...patch, ...(options?.coalesceKey ? { coalesceKey: options.coalesceKey } : {}) },
            options?.description,
          );
        }}
        onCommitDocumentHeight={() => {
          mainCommandClient.commitEdit();
        }}
        animationTimeMs={effectiveMainAnimationTimeMs}
        hasAnimatedComponents={hasAnimatedComponentsOnMain}
        componentAnimPlaying={componentAnimPlaying}
        onToggleComponentAnimPlaying={toggleComponentAnimPlaying}
        studioActions={selectionActions.createStudioActionsForTarget('main')}
        canvasContextMenuExtras={mainCanvasContextMenuExtras}
        motionPaths={activeEditorId === 'main' ? pathStudio.activeCanvasMotionPaths : undefined}
        motionPathSpacingDotsByNodeId={activeEditorId === 'main' ? pathStudio.motionPathSpacingDotsByNodeId : undefined}
        selectedMotionPathPoint={activeEditorId === 'main' ? pathStudio.selectedMotionPathPoint : null}
        onSelectMotionPathPoint={pathStudio.setSelectedMotionPathPoint}
        onUpdateMotionPath={activeEditorId === 'main' ? pathStudio.handleUpdateCanvasMotionPath : undefined}
        showMorphCorrespondence={false}
        morphCorrespondenceMetaByNodeId={activeEditorId === 'main' ? pathStudio.morphCorrespondenceMetaByNodeId : undefined}
        onPickMorphStartVertex={undefined}
        {...prototypeBridge.mainCanvasProps}
        prototypeCanvasVisible={prototypeBridge.visible}
        prototypeCanvasToggleEnabled={activeEditorId === 'main'}
        onTogglePrototypeCanvas={prototypeBridge.toggleVisibility}
        prototypeCanvasOverlayProps={{
          project: state.project,
          activePageId,
          activeEditorId: 'main',
          previewStateId: prototypeBridge.secondaryHostProps.prototypeCanvasPreviewStateId,
          commandClient: mainCommandClient,
          onClose: prototypeBridge.toggleVisibility,
          onNotice,
        }}
        instanceRigPosesByPath={rigEditor.instanceRigPosesByPath}
        rigEditor={rigEditor.mainCanvasRigEditorProps}
        pageRigModeActive={pageRigModeActive}
        onTogglePageRigMode={rigEditor.togglePageRigMode}
        {...buildMainPageRigDockProps({
          pageRigModeActive,
          rigs: activeDocument.rigs,
          selectedRigId: rigEditor.mainCanvasRigEditorProps.selectedRigId,
          selectedBoneId: rigEditor.mainCanvasRigEditorProps.selectedBoneId,
          activePosesByRigId: mainRigPosesByRigId,
          motion,
          stateMachine,
          onSelectRigAndBone: (rigId, boneId) => rigEditor.selectRigAndBone(rigId, boneId, 'main'),
          onCreateNewRig: () => rigEditor.createNewRig('main'),
          onFocusStudio,
        })}
      />

  );
}
