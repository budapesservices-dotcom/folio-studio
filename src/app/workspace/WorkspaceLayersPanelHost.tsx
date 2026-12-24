import type { RefObject } from 'preact';
import type { getActiveDocument, getActivePage } from '../../core/document/project';
import type { EditorTarget, getActiveEditorContext } from '../editorContext';
import type { useWorkspaceStores } from '../useWorkspaceStores';
import type { useWorkspaceWindows } from './useWorkspaceWindows';
import type { useWorkspaceToolState } from './useWorkspaceToolState';
import type { useLayerPanelController } from './useLayerPanelController';
import type { usePanelResizeController } from './usePanelResizeController';
import type { useSelectionAndVectorActions } from './useSelectionAndVectorActions';
import type { usePageAndTemplateActions } from './usePageAndTemplateActions';
import type { PrototypeCanvasWorkspaceBridge } from './usePrototypeCanvasWorkspaceBridge';
import type { RigEditorController } from './useRigEditorController';
import { LayersPanel } from './LayersPanel';

type Stores = ReturnType<typeof useWorkspaceStores>;
type Windows = ReturnType<typeof useWorkspaceWindows>;
type ToolShell = ReturnType<typeof useWorkspaceToolState>;
type Layers = ReturnType<typeof useLayerPanelController>;
type PanelResize = ReturnType<typeof usePanelResizeController>;
type SelectionActions = ReturnType<typeof useSelectionAndVectorActions>;
type PageActions = ReturnType<typeof usePageAndTemplateActions>;

export interface WorkspaceLayersPanelHostProps {
  windows: Windows;
  panelResize: PanelResize;
  activeEditorId: EditorTarget;
  focusedPage: ReturnType<typeof getActivePage> | null;
  layerContextLabel: string;
  layerContextTitle: string;
  layers: Layers;
  focusedEditor: ReturnType<typeof getActiveEditorContext>;
  toolShell: ToolShell;
  prototypeBridge: PrototypeCanvasWorkspaceBridge;
  state: Stores['state'];
  canPaste: boolean;
  selectionActions: SelectionActions;
  focusedDocument: ReturnType<typeof getActiveDocument>;
  focusedCommandClient: ReturnType<Stores['getCommandClient']>;
  pageActions: PageActions;
  rigEditor: RigEditorController;
  nodeLogicLeftSidebarPortalRef: RefObject<HTMLDivElement>;
}

export function WorkspaceLayersPanelHost({
  windows,
  panelResize,
  activeEditorId,
  focusedPage,
  layerContextLabel,
  layerContextTitle,
  layers,
  focusedEditor,
  toolShell,
  prototypeBridge,
  state,
  canPaste,
  selectionActions,
  focusedDocument,
  focusedCommandClient,
  pageActions,
  rigEditor,
  nodeLogicLeftSidebarPortalRef,
}: WorkspaceLayersPanelHostProps) {
  return (
      <LayersPanel
        visible={windows.layersVisible}
        width={panelResize.panelWidths.layers}
        isResizing={panelResize.resizingPanel === 'layers'}
        resizeHandleRef={panelResize.layersResizeHandleRef}
        nodeLogicSidebarActive={windows.activeSidebarTab === 'node-logic'}
        nodeLogicSidebarPortalRef={nodeLogicLeftSidebarPortalRef}
        activeEditorId={activeEditorId}
        focusedPageId={focusedPage?.id ?? undefined}
        layerContextLabel={layerContextLabel}
        layerContextTitle={layerContextTitle}
        layerSourceNodes={layers.layerSourceNodes}
        layerRows={layers.layerRows}
        layerEffectiveStates={layers.layerEffectiveStates}
        selectedNodeIds={focusedEditor.state.selectedNodeIds}
        collapsedLayerIds={layers.activeCollapsedLayers ?? []}
        layerDropTarget={layers.layerDropTarget}
        layerRename={layers.layerRename}
        layerRenameInputRef={layers.layerRenameInputRef}
        layerColorPickerKey={layers.layerColorPickerKey}
        searchQuery={layers.layerSearchQuery}
        isSearchActive={layers.isSearchActive}
        searchMatchedIds={layers.searchMatchedIds}
        searchMatchCount={layers.searchMatchCount}
        onSearchQueryChange={layers.setLayerSearchQuery}
        onStartResize={panelResize.startPanelResize}
        onResizeDoubleClick={panelResize.handlePanelResizeDoubleClick}
        onResizeKeyDown={panelResize.handlePanelResizeKeyDown}
        onHoverHint={() => toolShell.updateToolbarHint(
          'LAYERS',
          'Each Layer is one object. Drag an object that is off Canvas to restore it; an object already on Canvas cannot be duplicated by dragging.',
          ['CTRL/CMD + M: MASK', 'CTRL/CMD + SHIFT + M: UNMASK'],
        )}
        onSelectLayer={(nodeId, modifiers) => prototypeBridge.handleLayerTreeSelect(nodeId, modifiers, layers.selectLayerFromPanel)}
        onOpenContextMenu={layers.openLayerContextMenu}
        onStartDrag={layers.startLayerDrag}
        onDragOver={layers.updateLayerDropTarget}
        onDrop={layers.dropLayer}
        onDragEnd={layers.endLayerDrag}
        onDragLeave={layers.clearLayerDropTarget}
        onToggleCollapsed={layers.toggleLayerCollapsed}
        onBeginBatchRename={layers.beginBatchRenameSelected}
        onUpdateRenameDraft={layers.updateLayerRenameDraft}
        onFinishRename={layers.finishLayerRename}
        onToggleColorPicker={layers.toggleLayerColorPicker}
        onToggleLayerProperty={layers.toggleLayerPropertyFromRow}
        components={state.project.components}
        onUnpackComponentInstance={(nodeId) => selectionActions.unpackComponentInstance(activeEditorId, nodeId)}
        canPaste={clipboardRef.current !== null}
        onPasteLayers={() => selectionActions.pasteSelection(activeEditorId)}
        onSelectAllLayers={() => focusedCommandClient.selectNodes(focusedDocument.nodes.map((node) => node.id), 'Select all layers')}
        onQuickAddLayer={(kind) => pageActions.addNode(kind)}
        rigPanel={{
          available: rigEditor.rigPanelAvailable,
          activeTab: rigEditor.leftPanelTab,
          onChangeTab: rigEditor.setLeftPanelTab,
          rigCount: rigEditor.activeRigs.length,
          boneHierarchyProps: {
            rigs: rigEditor.activeRigs,
            activeRig: rigEditor.activeRig,
            selectedBoneId: rigEditor.activeSelectedBoneId,
            canvasNodes: rigEditor.activeDocument.nodes,
            selectedNodeIds: rigEditor.activeSelectedNodeIds,
            activePosesByRigId: rigEditor.activePosesByRigId,
            onSelectRigAndBone: (rigId, boneId) => rigEditor.selectRigAndBone(rigId, boneId),
            onCreateNewRig: () => rigEditor.createNewRig(),
            onDeleteRig: (rigId) => rigEditor.deleteRig(rigId),
            onAddChildBone: (rigId, parentBoneId) => rigEditor.addChildBone(rigId, parentBoneId),
            onAddSiblingBone: (rigId, refBoneId) => rigEditor.addSiblingBone(rigId, refBoneId),
            onRenameBone: (rigId, boneId, name) =>
              rigEditor.updateBoneProps(rigId, boneId, { name }, `Rename bone to "${name}"`),
            onReparentBone: (rigId, boneId, nextParentId) =>
              rigEditor.reparentBone(rigId, boneId, nextParentId),
            onDeleteBone: (rigId, boneId, strategy) =>
              rigEditor.deleteBone(rigId, boneId, strategy),
            onBindNode: (rigId, boneId, nodeId) => rigEditor.bindNode(rigId, boneId, nodeId),
            onUnbindNode: (rigId, nodeId) => rigEditor.unbindNode(rigId, nodeId),
            onResetRigPose: (rigId) => rigEditor.resetRigPose(rigId),
          },
        }}
      />
  );
}
