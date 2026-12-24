import type { RefObject } from 'preact';
import type { ComponentDefinition } from '../../core/document/types';
import type { getActiveDocument, getActivePage } from '../../core/document/project';
import type { getComponentOverrideTargets } from '../../core/document/components';
import type { EditorTarget } from '../editorContext';
import type { NodeLogicOwnerContext } from './nodeLogicGraphHelpers';
import type { useWorkspaceStores } from '../useWorkspaceStores';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { useLayerPanelController } from './useLayerPanelController';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { usePageAndTemplateActions } from './usePageAndTemplateActions';
import type { useComponentMasterLifecycle } from './useComponentMasterLifecycle';
import type { useQuickInteractionActions } from './useQuickInteractionActions';
import type { useWorkspaceDerivedActions } from './useWorkspaceDerivedActions';
import type { useWorkspaceMotionBridge } from './useWorkspaceMotionBridge';
import type { useMediaAndFontsLifecycle } from './useMediaAndFontsLifecycle';
import type { CanvasPathStudioBridge } from './useCanvasPathStudioBridge';
import type { PrototypeCanvasWorkspaceBridge } from './usePrototypeCanvasWorkspaceBridge';
import type { RigEditorController } from './useRigEditorController';
import type { usePanelResizeController } from './usePanelResizeController';
import type { useWorkspaceLogicRuntimeSnapshot } from './useWorkspaceLogicRuntimeSnapshot';
import { WorkspaceInspectorHost } from './WorkspaceInspectorHost';
import { WorkspaceSecondaryWindowsHost } from './WorkspaceSecondaryWindowsHost';

type Stores = ReturnType<typeof useWorkspaceStores>;
type Windows = ReturnType<typeof useWorkspaceWindows>;
type ToolShell = ReturnType<typeof useWorkspaceToolState>;
type DesignSystem = ReturnType<typeof useDesignSystemActions>;
type Layers = ReturnType<typeof useLayerPanelController>;
type SelectionActions = ReturnType<typeof useSelectionAndVectorActions>;
type PageActions = ReturnType<typeof usePageAndTemplateActions>;
type ComponentMaster = ReturnType<typeof useComponentMasterLifecycle>;
type QuickInteractions = ReturnType<typeof useQuickInteractionActions>;
type DerivedActions = ReturnType<typeof useWorkspaceDerivedActions>;
type MotionBridge = ReturnType<typeof useWorkspaceMotionBridge>;
type MediaLifecycle = ReturnType<typeof useMediaAndFontsLifecycle>;
type PanelResize = ReturnType<typeof usePanelResizeController>;
type LogicRuntime = ReturnType<typeof useWorkspaceLogicRuntimeSnapshot>;

export interface WorkspaceEditorSurfaceHostsProps {
  state: Stores['state'];
  componentState: Stores['componentState'];
  activePageId: string;
  activeEditorId: EditorTarget;
  activePage: ReturnType<typeof getActivePage>;
  componentDocument: ReturnType<typeof getActiveDocument>;
  focusedDocument: ReturnType<typeof getActiveDocument>;
  componentCanvasDocument: MotionBridge['componentCanvasDocument'];
  mergedWorkspaceAssets: Stores['state']['project']['assets'];
  nodeLogicOwnerContext: NodeLogicOwnerContext;
  onNodeLogicOwnerContextChange: (context: NodeLogicOwnerContext) => void;
  onOpenNodeLogicOwner: (owner: NodeLogicOwnerContext) => void;
  componentCanvasVisible: boolean;
  nodeLogicVisible: boolean;
  animationWorkspaceVisible: boolean;
  pendingOpenComponentName: string | null;
  nodeLogicLeftSidebarPortalRef: RefObject<HTMLDivElement>;
  nodeLogicRightSidebarPortalRef: RefObject<HTMLDivElement>;
  mainCommandClient: Stores['mainCommandClient'];
  componentCommandClient: Stores['componentCommandClient'];
  selectionSourceRef: RefObject<'layers' | 'canvas'>;
  windows: Windows;
  toolShell: ToolShell;
  designSystem: DesignSystem;
  layers: Layers;
  selectionActions: SelectionActions;
  componentMaster: ComponentMaster;
  quickInteractions: QuickInteractions;
  motion: MotionBridge['motion'];
  stateMachine: MotionBridge['stateMachine'];
  motionAutoKeyBridge: MotionBridge['motionAutoKeyBridge'];
  pathStudio: CanvasPathStudioBridge;
  componentCanvasContextMenuExtras: DerivedActions['componentCanvasContextMenuExtras'];
  onSetActiveEditorId: (editorId: EditorTarget) => void;
  onInsertImageFiles: MediaLifecycle['handleInsertImageFiles'];
  onOpenAnimationWorkspace: () => void;
  onSwitchToComponentDesign: () => void;
  onOpenComponentRack: () => void;
  onOpenMotionExport: () => void;
  onNotice: (message: string) => void;
  prototypeBridge: PrototypeCanvasWorkspaceBridge;
  onRuntimeSnapshotChange: LogicRuntime['handleLogicRuntimeSnapshotChange'];
  rigEditor: RigEditorController;
  selectedInstanceComponent: ComponentDefinition | null;
  instanceOverrideTargets: ReturnType<typeof getComponentOverrideTargets> | null;
  canRemoveFromCanvas: boolean;
  focusedCommandClient: ReturnType<Stores['getCommandClient']>;
  panelResize: PanelResize;
  activeStudioActions: ReturnType<SelectionActions['createStudioActionsForTarget']>;
  onChooseTool: ToolShell['chooseCanvasTool'];
  onUpdateToolOptions: ToolShell['updateToolOptions'];
  onUpdateToolbarHint: ToolShell['updateToolbarHint'];
  onReplaceImageFile: MediaLifecycle['handleReplaceImageFile'];
  onUploadMediaAsset: MediaLifecycle['handleUploadMediaAsset'];
  onImportFontFiles: MediaLifecycle['handleImportFontFiles'];
  activeLogicRuntime: LogicRuntime['logicRuntimeState'];
}

export function WorkspaceEditorSurfaceHosts({
  state,
  componentState,
  activePageId,
  activeEditorId,
  activePage,
  componentDocument,
  focusedDocument,
  componentCanvasDocument,
  mergedWorkspaceAssets,
  nodeLogicOwnerContext,
  onNodeLogicOwnerContextChange,
  onOpenNodeLogicOwner,
  componentCanvasVisible,
  nodeLogicVisible,
  animationWorkspaceVisible,
  pendingOpenComponentName,
  nodeLogicLeftSidebarPortalRef,
  nodeLogicRightSidebarPortalRef,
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
  prototypeBridge,
  onRuntimeSnapshotChange,
  rigEditor,
  selectedInstanceComponent,
  instanceOverrideTargets,
  canRemoveFromCanvas,
  focusedCommandClient,
  panelResize,
  activeStudioActions,
  onChooseTool,
  onUpdateToolOptions,
  onUpdateToolbarHint,
  onReplaceImageFile,
  onUploadMediaAsset,
  onImportFontFiles,
  activeLogicRuntime,
}: WorkspaceEditorSurfaceHostsProps) {
  return (
    <>
      <WorkspaceSecondaryWindowsHost
        project={state.project}
        activePageId={activePageId}
        activeEditorId={activeEditorId}
        componentAssets={mergedWorkspaceAssets}
        nodeLogicOwnerContext={nodeLogicOwnerContext}
        onNodeLogicOwnerContextChange={setNodeLogicOwnerContext}
        onOpenNodeLogicOwner={(owner) => {
          if (owner.scope === 'component') {
            const comp = state.project.components.find((c) => c.id === owner.componentId);
            if (comp) {
              componentMaster.openMasterComponent(comp);
              setNotice(`Opened Component Master “${comp.name}”.`);
            } else {
              setNotice('Owning component was not found.');
            }
            return;
          }
          if (owner.scope === 'page') {
            const targetPage = state.project.pages.find((p) => p.id === owner.pageId);
            if (targetPage && targetPage.id !== activePageId) {
              pageActions.switchPage(targetPage);
            }
            windows.openMainCanvas();
            if (targetPage) setNotice(`Opened Page “${targetPage.name}”.`);
            return;
          }
          windows.openMainCanvas();
        }}
        componentProject={componentState.project}
        componentPage={getActivePage(componentState.project)}
        componentDocument={componentDocument}
        componentCanvasDocument={componentCanvasDocument}
        componentSelectedNodeIds={componentState.selectedNodeIds}
        componentCanUndo={componentState.past.length > 0}
        componentCanRedo={componentState.future.length > 0}
        componentCanvasVisible={componentCanvasVisible}
        nodeLogicVisible={nodeLogicVisible}
        nodeLogicLeftSidebarPortalRef={nodeLogicLeftSidebarPortalRef}
        nodeLogicRightSidebarPortalRef={nodeLogicRightSidebarPortalRef}
        animationWorkspaceVisible={animationWorkspaceVisible}
        pendingOpenComponentName={pendingOpenComponentName}
        mainCommandClient={mainCommandClient}
        componentCommandClient={componentCommandClient}
        selectionSourceRef={selectionSourceRef}
        windows={windows}
        toolShell={toolShell}
        designSystem={designSystem}
        layers={layers}
        selectionActions={selectionActions}
        componentMaster={componentMaster}
        quickInteractions={quickInteractions}
        motion={motion}
        stateMachine={stateMachine}
        motionAutoKeyBridge={motionAutoKeyBridge}
        pathStudio={pathStudio}
        componentCanvasContextMenuExtras={componentCanvasContextMenuExtras}
        onSetActiveEditorId={setActiveEditorId}
        onInsertImageFiles={handleInsertImageFiles}
        onOpenAnimationWorkspace={openComponentAnimationSurface}
        onSwitchToComponentDesign={switchAnimationToComponentDesign}
        onOpenComponentRack={() => {
          windows.setComponentRackOpen(true);
          windows.focusWindow('component-rack');
        }}
        onOpenMotionExport={() => toolShell.setMotionExportOpen(true)}
        onNotice={setNotice}
        {...prototypeBridge.secondaryHostProps}
        onRuntimeSnapshotChange={handleLogicRuntimeSnapshotChange}
        rigEditor={rigEditor}
      />

      <WorkspaceInspectorHost
        project={state.project}
        assets={activeEditorId === 'component' ? mergedWorkspaceAssets : state.project.assets}
        activePageId={activePageId}
        focusedDocument={focusedDocument}
        activeEditorId={activeEditorId}
        inspectorSelectedNode={inspectorSelectedNode}
        inspectorSelectedNodes={inspectorSelectedNodes}
        selectedInstanceComponent={selectedInstanceComponent}
        instanceOverrideTargets={instanceOverrideTargets}
        canRemoveFromCanvas={selectionSourceRef.current !== 'layers'}
        toolOptions={toolShell.toolOptions}
        mainCommandClient={mainCommandClient}
        componentCommandClient={componentCommandClient}
        focusedCommandClient={focusedCommandClient}
        windows={windows}
        panelResize={panelResize}
        nodeLogicSidebarPortalRef={nodeLogicRightSidebarPortalRef}
        designSystem={designSystem}
        selectionActions={selectionActions}
        pageActions={pageActions}
        componentMaster={componentMaster}
        quickInteractions={quickInteractions}
        motion={motion}
        motionAutoKeyBridge={motionAutoKeyBridge}
        pathStudio={pathStudio}
        activeStudioActions={activeStudioActions}
        onChooseTool={toolShell.chooseCanvasTool}
        onUpdateToolOptions={toolShell.updateToolOptions}
        onUpdateToolbarHint={toolShell.updateToolbarHint}
        onInsertImageFiles={handleInsertImageFiles}
        onReplaceImageFile={handleReplaceImageFile}
        onUploadMediaAsset={handleUploadMediaAsset}
        onImportFontFiles={handleImportFontFiles}
        runtimeNodeOverrides={activeLogicRuntime?.nodeOverrides}
        runtimeExplicitNodeOverrides={activeLogicRuntime?.explicitNodeOverrides}
        rigEditor={rigEditor}
      />

    </>
  );
}
