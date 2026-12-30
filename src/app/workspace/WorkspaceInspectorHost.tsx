import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  FolioDocument,
  FolioProject,
} from '../../core/document/types';
import type { getComponentOverrideTargets } from '../../core/document/components';
import type { CanvasToolId, CanvasToolOptions } from '../../engines/canvas/tools/types';
import type { EditorTarget } from '../editorContext';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import { InspectorPanel } from '../InspectorPanel';
import { StudioIcon } from './StudioIcon';
import type { CanvasPathStudioBridge } from './useCanvasPathStudioBridge';
import type { MotionPlaybackController } from './useMotionPlayback';
import type { useComponentMasterLifecycle } from './useComponentMasterLifecycle';
import type { useDesignSystemActions } from './useDesignSystemActions';
import type { usePageAndTemplateActions } from './usePageAndTemplateActions';
import type { usePanelResizeController } from './usePanelResizeController';
import type { useQuickInteractionActions } from './useQuickInteractionActions';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { useWorkspaceMotionBridge } from './useWorkspaceMotionBridge';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import type { RigEditorController } from './useRigEditorController';
import type { StockMediaSearchItem } from '../../core/document/stockMedia';

export interface WorkspaceInspectorHostProps {
  project: FolioProject;
  assets?: readonly AssetReference[];
  activePageId: string;
  focusedDocument: FolioDocument;
  activeEditorId: EditorTarget;
  inspectorSelectedNode: DesignNode | null;
  inspectorSelectedNodes: readonly DesignNode[];
  selectedInstanceComponent: ComponentDefinition | null;
  instanceOverrideTargets: ReturnType<typeof getComponentOverrideTargets> | null;
  canRemoveFromCanvas: boolean;
  toolOptions: CanvasToolOptions;
  mainCommandClient: MainCanvasCommandClient;
  componentCommandClient: MainCanvasCommandClient;
  focusedCommandClient: MainCanvasCommandClient;
  windows: ReturnType<typeof useWorkspaceWindows>;
  panelResize: ReturnType<typeof usePanelResizeController>;
  nodeLogicSidebarPortalRef: RefObject<HTMLDivElement>;
  designSystem: ReturnType<typeof useDesignSystemActions>;
  selectionActions: ReturnType<typeof useSelectionAndVectorActions>;
  pageActions: ReturnType<typeof usePageAndTemplateActions>;
  componentMaster: ReturnType<typeof useComponentMasterLifecycle>;
  quickInteractions: ReturnType<typeof useQuickInteractionActions>;
  motion: MotionPlaybackController;
  motionAutoKeyBridge: ReturnType<typeof useWorkspaceMotionBridge>['motionAutoKeyBridge'];
  pathStudio: CanvasPathStudioBridge;
  activeStudioActions: ReturnType<ReturnType<typeof useSelectionAndVectorActions>['createStudioActionsForTarget']>;
  onChooseTool: (toolId: CanvasToolId, target?: EditorTarget) => void;
  onUpdateToolOptions: (patch: Partial<CanvasToolOptions>) => void;
  onUpdateToolbarHint: (panel: string, description: string, shortcuts?: string[]) => void;
  onInsertImageFiles: (files: readonly File[], targetEditor?: EditorTarget, dropPoint?: { x: number; y: number }) => Promise<void>;
  onReplaceImageFile?: (nodeId: string, file: File, options?: { keepAlt?: boolean }, targetEditor?: EditorTarget) => Promise<void>;
  onUploadMediaAsset?: (
    file: File,
    kind: 'image' | 'video',
    targetEditor?: EditorTarget,
  ) => Promise<{ asset: AssetReference | null; error?: string }>;
  onImportStockMedia?: (
    item: StockMediaSearchItem,
    workerUrl: string,
    targetEditor?: EditorTarget,
  ) => Promise<{ asset: AssetReference | null; error?: string }>;
  onImportFontFiles: (files: readonly File[], targetEditor?: EditorTarget) => Promise<void>;
  runtimeNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  runtimeExplicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  rigEditor?: RigEditorController;
}

export function WorkspaceInspectorHost({
  project,
  assets,
  activePageId,
  focusedDocument,
  activeEditorId,
  inspectorSelectedNode,
  inspectorSelectedNodes,
  selectedInstanceComponent,
  instanceOverrideTargets,
  canRemoveFromCanvas,
  toolOptions,
  mainCommandClient,
  componentCommandClient,
  focusedCommandClient,
  windows,
  panelResize,
  nodeLogicSidebarPortalRef,
  designSystem,
  selectionActions,
  pageActions,
  componentMaster,
  quickInteractions,
  motion,
  motionAutoKeyBridge,
  pathStudio,
  activeStudioActions,
  onChooseTool,
  onUpdateToolOptions,
  onUpdateToolbarHint,
  onInsertImageFiles,
  onReplaceImageFile,
  onUploadMediaAsset,
  onImportStockMedia,
  onImportFontFiles,
  runtimeNodeOverrides,
  runtimeExplicitNodeOverrides,
  rigEditor,
}: WorkspaceInspectorHostProps) {
  const [preferLayerInRigMode, setPreferLayerInRigMode] = useState(false);
  const rigInspectorActive = Boolean(
    rigEditor &&
    rigEditor.workspaceToolMode === 'animation' &&
    rigEditor.activeRig &&
    rigEditor.activeBone,
  );
  const rigBoneId = rigEditor?.activeBone?.id ?? null;

  useEffect(() => {
    setPreferLayerInRigMode(false);
  }, [rigInspectorActive, rigBoneId]);

  const showBoneInspector = Boolean(
    rigInspectorActive && (!preferLayerInRigMode || !inspectorSelectedNode),
  );

  const rigInspectorProps =
    rigInspectorActive && rigEditor && rigEditor.activeRig && rigEditor.activeBone
      ? {
          active: true,
          showBoneInspector,
          onSwitchToBoneInspector: () => setPreferLayerInRigMode(false),
          onSwitchToLayerInspector: inspectorSelectedNode
            ? () => setPreferLayerInRigMode(true)
            : undefined,
          rig: rigEditor.activeRig,
          bone: rigEditor.activeBone,
          canvasNodes: rigEditor.activeDocument.nodes,
          selectedNodeIds: rigEditor.activeSelectedNodeIds,
          activePose:
            rigEditor.activePosesByRigId[rigEditor.activeRig.id]?.[rigEditor.activeBone.id],
          rigHasLivePose: rigEditor.activeRigHasLivePose,
          onUpdateBone: (patch: Parameters<RigEditorController['updateBoneProps']>[2], desc?: string, coalesceKey?: string) =>
            rigEditor.updateBoneProps(
              rigEditor.activeRig!.id,
              rigEditor.activeBone!.id,
              patch,
              desc,
              coalesceKey,
            ),
          onReparentBone: (nextParentBoneId: string | null) =>
            rigEditor.reparentBone(
              rigEditor.activeRig!.id,
              rigEditor.activeBone!.id,
              nextParentBoneId,
            ),
          onUpdateRootAnchor: (
            patch: Partial<{ x: number; y: number; rotationDeg: number; pinned: boolean }>,
            coalesceKey?: string,
          ) => rigEditor.updateRootAnchor(rigEditor.activeRig!.id, patch, coalesceKey),
          onUpdateLivePose: (pose: Parameters<RigEditorController['updateLiveBonePose']>[2]) =>
            rigEditor.updateLiveBonePose(
              rigEditor.activeRig!.id,
              rigEditor.activeBone!.id,
              pose,
            ),
          onResetBonePose: () =>
            rigEditor.resetBonePose(rigEditor.activeRig!.id, rigEditor.activeBone!.id),
          onResetRigPose: () => rigEditor.resetRigPose(rigEditor.activeRig!.id),
          onBindNode: (nodeId: string) =>
            rigEditor.bindNode(rigEditor.activeRig!.id, rigEditor.activeBone!.id, nodeId),
          onRebindNode: (nodeId: string, nextBoneId: string) =>
            rigEditor.bindNode(rigEditor.activeRig!.id, nextBoneId, nodeId),
          onUnbindNode: (nodeId: string) =>
            rigEditor.unbindNode(rigEditor.activeRig!.id, nodeId),
          onUpdatePathSkinWeights: (nodeId: string, pointWeights: Parameters<RigEditorController['updatePathSkinWeights']>[2]) =>
            rigEditor.updatePathSkinWeights(rigEditor.activeRig!.id, nodeId, pointWeights),
          onUnbindPathSkin: (nodeId: string) =>
            rigEditor.unbindPathSkin(rigEditor.activeRig!.id, nodeId),
          onCommitEdit: () => rigEditor.commitRigEdit(),
        }
      : null;

  const instanceRigPreviewProps =
    rigEditor &&
    activeEditorId === 'main' &&
    inspectorSelectedNode?.type === 'component-instance' &&
    selectedInstanceComponent &&
    (selectedInstanceComponent.document.rigs?.length ?? 0) > 0
      ? {
          instanceNodeId: inspectorSelectedNode.id,
          instanceName: inspectorSelectedNode.name,
          component: selectedInstanceComponent,
          instancePoses: rigEditor.instanceRigPosesByPath[inspectorSelectedNode.id],
          onUpdatePose: (
            rigId: string,
            boneId: string,
            pose: Parameters<RigEditorController['updateInstanceRigPose']>[3],
          ) => rigEditor.updateInstanceRigPose(inspectorSelectedNode.id, rigId, boneId, pose),
          onResetInstancePoses: () => rigEditor.resetInstanceRigPoses(inspectorSelectedNode.id),
        }
      : null;

  return (
    <InspectorPanel
      visible={windows.inspectorVisible}
      width={panelResize.panelWidths.inspector}
      isResizing={panelResize.resizingPanel === 'inspector'}
      resizeHandleRef={panelResize.inspectorResizeHandleRef}
      nodeLogicSidebarActive={windows.activeSidebarTab === 'node-logic'}
      nodeLogicSidebarPortalRef={nodeLogicSidebarPortalRef}
      activeEditorId={activeEditorId}
      selectedNode={inspectorSelectedNode}
      selectedNodes={[...inspectorSelectedNodes]}
      selectedCount={inspectorSelectedNodes.length}
      canRemoveFromCanvas={canRemoveFromCanvas}
      selectedInstanceComponent={selectedInstanceComponent}
      editingMasterComponent={componentMaster.editingComponent}
      instanceOverrideTargets={instanceOverrideTargets}
      activeBreakpoint={designSystem.activeBreakpoint}
      designTokens={designSystem.designTokens}
      assets={assets ?? project.assets}
      defaultFillColor={toolOptions.fillColor}
      renderIcon={(name) => <StudioIcon name={name} />}
      onStartResize={panelResize.startPanelResize}
      onResizeDoubleClick={panelResize.handlePanelResizeDoubleClick}
      onResizeKeyDown={panelResize.handlePanelResizeKeyDown}
      onCommitEdit={() => {
        mainCommandClient.commitEdit();
        componentCommandClient.commitEdit();
      }}
      onHoverHint={() =>
        onUpdateToolbarHint(
          'INSPECTOR',
          'Edit the selected layer’s position, dimensions, fills, gradients, effects, typography, layout, and contract.',
        )
      }
      onRemoveFromCanvas={(nodeId) => {
        focusedCommandClient.setNodesCanvasState([nodeId], false, 'Remove from canvas');
      }}
      onUpdateSelected={motionAutoKeyBridge.handleInspectorUpdateSelected}
      onUpdateSelectedStyle={motionAutoKeyBridge.handleInspectorUpdateSelectedStyle}
      onTogglePropertyKeyframe={motion.togglePropertyKeyframe}
      isPropertyKeyedAtPlayhead={motion.isPropertyKeyedAtPlayhead}
      positionLockedByMotionPath={pathStudio.positionLockedByMotionPath}
      autoOrientByMotionPath={pathStudio.autoOrientByMotionPath}
      onApplyAutoLayout={designSystem.applyAutoLayout}
      onConvertFrameLayoutMode={designSystem.convertFrameLayoutMode}
      autoLayoutConstructionPlan={designSystem.autoLayoutConstructionPlan}
      allowNestedAutoConstruct={designSystem.allowNestedAutoConstruct}
      onPreviewAutoLayoutConstruct={designSystem.previewAutoLayoutConstruct}
      onCommitAutoLayoutConstruct={designSystem.commitAutoLayoutConstruct}
      onCancelAutoLayoutConstruct={designSystem.cancelAutoLayoutConstruct}
      onSwitchBreakpoint={designSystem.setActiveBreakpoint}
      onUpdateInstanceOverride={selectionActions.updateInstanceOverride}
      onUpdateInstanceVariant={designSystem.updateInstanceVariant}
      onUpdateInstanceSlot={designSystem.updateInstanceSlot}
      onUpdateMasterContract={designSystem.updateMasterContract}
      onToggleComponentNodeLogic={designSystem.toggleComponentNodeLogic}
      onResetInstanceOverrides={selectionActions.resetInstanceOverrides}
      onDetachInstance={selectionActions.detachSelectedInstance}
      onConvertToPath={selectionActions.handleConvertToPath}
      onTogglePathClosed={selectionActions.handleTogglePathClosed}
      onSimplifyPath={selectionActions.handleSimplifyPath}
      onChooseTool={onChooseTool}
      onQuickAdd={pageActions.addNode}
      onInsertImageFiles={(files) => { void onInsertImageFiles(files, activeEditorId); }}
      onReplaceImageFile={
        onReplaceImageFile
          ? (nodeId, file, options) => { void onReplaceImageFile(nodeId, file, options, activeEditorId); }
          : undefined
      }
      onUploadMediaAsset={
        onUploadMediaAsset
          ? (file, kind) => onUploadMediaAsset(file, kind, activeEditorId)
          : undefined
      }
      onImportStockMedia={
        onImportStockMedia
          ? (item, workerUrl) => onImportStockMedia(item, workerUrl, activeEditorId)
          : undefined
      }
      onSelectNode={(nodeId) => {
        focusedCommandClient.selectNodes([nodeId], 'Focus layer from Accessibility Overview');
      }}
      onImportFontFiles={(files) => { void onImportFontFiles(files, activeEditorId); }}
      onDuplicateSelection={() => selectionActions.duplicateSelection(activeEditorId)}
      onCopySelection={() => selectionActions.copySelection(activeEditorId)}
      project={project}
      activePageId={activePageId}
      scopedNodes={focusedDocument.nodes}
      onCreateQuickInteraction={quickInteractions.createQuickInteraction}
      onUpdateQuickInteraction={quickInteractions.updateQuickInteraction}
      onDeleteQuickInteraction={quickInteractions.deleteQuickInteraction}
      onOpenInteractionInNodeGraph={quickInteractions.openInteractionInNodeGraph}
      colorBlendMode={toolOptions.colorBlendMode}
      onChangeColorBlendMode={(colorBlendMode) => onUpdateToolOptions({ colorBlendMode })}
      onPromoteSelectionToComponent={
        inspectorSelectedNode
          ? () => componentMaster.saveNodesAsComponent([inspectorSelectedNode], focusedDocument.nodes)
          : undefined
      }
      studioActions={activeStudioActions}
      runtimeNodeOverrides={runtimeNodeOverrides}
      runtimeExplicitNodeOverrides={runtimeExplicitNodeOverrides}
      rigInspector={rigInspectorProps}
      instanceRigPreview={instanceRigPreviewProps}
      focusedDocument={focusedDocument}
      onUpdatePageHeight={
        activeEditorId === 'main'
          ? (patch) => mainCommandClient.setDocumentHeightConfig(patch)
          : undefined
      }
    />
  );
}
