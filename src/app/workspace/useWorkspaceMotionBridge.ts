import { useMemo } from 'preact/hooks';
import { getActivePage } from '../../core/document/project';
import type { DesignNode, FolioDocument, FolioProject } from '../../core/document/types';
import type { EditorTarget } from '../editorContext';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { ToolOperationExecutor } from '../toolOperationExecutor';
import { isComponentAnimationContextActive } from './animationWorkspaceModel';
import { createMotionAutoKeyBridge } from './motionAutoKeyBridge';
import { useAnimatedComponentsClock } from './useAnimatedComponentsClock';
import { useMotionPlayback } from './useMotionPlayback';

export interface UseWorkspaceMotionBridgeOptions {
  activeEditorId: EditorTarget;
  animationWorkspaceOpen?: boolean;
  editingComponentId?: string | null;
  mainProject: FolioProject;
  componentProject: FolioProject;
  activeDocument: FolioDocument;
  componentDocument: FolioDocument;
  editingComponentName?: string;
  selectedNode: DesignNode | null;
  selectedNodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  componentSelectedNodeIds?: readonly string[];
  focusedCommandClient: MainCanvasCommandClient;
  componentCommandClient?: MainCanvasCommandClient;
  mainToolOperationExecutor: ToolOperationExecutor;
  componentToolOperationExecutor: ToolOperationExecutor;
  onUpdateSelectedFallback: (patch: Partial<DesignNode>, coalesceKey?: string) => void;
  onUpdateSelectedStyleFallback: (patch: Record<string, string | number>, coalesceKey?: string) => void;
  onSampledColorOption: (color: string, colorTarget: 'fill' | 'stroke') => void;
  onCanvasInteraction: () => void;
  onNotice: (message: string) => void;
}

export function useWorkspaceMotionBridge(options: UseWorkspaceMotionBridgeOptions) {
  const {
    activeEditorId,
    animationWorkspaceOpen = false,
    editingComponentId = null,
    mainProject,
    componentProject,
    activeDocument,
    componentDocument,
    editingComponentName,
    selectedNode,
    selectedNodes,
    selectedNodeIds,
    componentSelectedNodeIds,
    focusedCommandClient,
    componentCommandClient,
    mainToolOperationExecutor,
    componentToolOperationExecutor,
    onUpdateSelectedFallback,
    onUpdateSelectedStyleFallback,
    onSampledColorOption,
    onCanvasInteraction,
    onNotice,
  } = options;

  const effectiveMotionScope: EditorTarget = animationWorkspaceOpen ? 'component' : activeEditorId;
  const externalSurfaceOpen = isComponentAnimationContextActive(animationWorkspaceOpen, editingComponentId);
  const activeMotionProject = effectiveMotionScope === 'component' ? componentProject : mainProject;
  const activeMotionPage = getActivePage(activeMotionProject);
  const activeMotionCommandClient =
    effectiveMotionScope === 'component' && componentCommandClient
      ? componentCommandClient
      : focusedCommandClient;
  const activeMotionSelectedNodeIds =
    effectiveMotionScope === 'component' && componentSelectedNodeIds
      ? componentSelectedNodeIds
      : selectedNodeIds;

  const motionExportProject = useMemo(() => {
    if (effectiveMotionScope !== 'component') return mainProject;
    return {
      ...activeMotionProject,
      metadata: {
        ...activeMotionProject.metadata,
        name: editingComponentName ?? activeMotionProject.metadata.name,
      },
      components: mainProject.components,
      assets: mainProject.assets,
      designTokens: mainProject.designTokens,
    };
  }, [effectiveMotionScope, mainProject, activeMotionProject, editingComponentName]);

  const motion = useMotionPlayback({
    workspaceScope: effectiveMotionScope,
    scopeContextId: effectiveMotionScope === 'component' ? editingComponentId : activeMotionPage.id,
    externalSurfaceOpen,
    project: activeMotionProject,
    activePage: activeMotionPage,
    selectedNodeIds: activeMotionSelectedNodeIds,
    commandClient: activeMotionCommandClient,
    onNotice,
  });

  const isActiveMotionPose = motion.isMotionSurfaceActive && (motion.previewActive || motion.isPlaying);
  const animatedActiveNodesById = useMemo(
    () => (
      isActiveMotionPose
        ? new Map(motion.animatedMainDocument.nodes.map((node) => [node.id, node]))
        : null
    ),
    [isActiveMotionPose, motion.animatedMainDocument.nodes],
  );
  const inspectorSelectedNode = isActiveMotionPose && selectedNode && animatedActiveNodesById
    ? (animatedActiveNodesById.get(selectedNode.id) ?? selectedNode)
    : selectedNode;
  const inspectorSelectedNodes = isActiveMotionPose && animatedActiveNodesById
    ? selectedNodes.map((node) => animatedActiveNodesById.get(node.id) ?? node)
    : selectedNodes;

  const canonicalNodes = (effectiveMotionScope === 'component' ? componentDocument : activeDocument).nodes;
  const canonicalNodesById = useMemo(
    () => new Map(canonicalNodes.map((node) => [node.id, node])),
    [canonicalNodes],
  );

  const motionAutoKeyBridge = useMemo(
    () =>
      createMotionAutoKeyBridge({
        activeEditorId: effectiveMotionScope,
        motion,
        inspectorSelectedNode,
        inspectorSelectedNodes,
        mainToolOperationExecutor,
        componentToolOperationExecutor,
        onUpdateSelectedFallback,
        onUpdateSelectedStyleFallback,
        onSampledColorOption,
        onCanvasInteraction,
        onNotice,
        getCanonicalNodeById: (nodeId) => canonicalNodesById.get(nodeId),
      }),
    [
      effectiveMotionScope,
      motion,
      inspectorSelectedNode,
      inspectorSelectedNodes,
      mainToolOperationExecutor,
      componentToolOperationExecutor,
      onUpdateSelectedFallback,
      onUpdateSelectedStyleFallback,
      onSampledColorOption,
      onCanvasInteraction,
      onNotice,
      canonicalNodesById,
    ],
  );

  const {
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying,
    effectiveMainAnimationTimeMs,
  } = useAnimatedComponentsClock({
    nodes: activeDocument.nodes,
    components: mainProject.components,
    activeEditorId,
    animationWorkspaceOpen,
    motionOpen: false,
    motionPlaying: motion.isPlaying,
    motionPreviewActive: motion.previewActive,
    motionPlayheadMs: motion.playheadMs,
  });

  const mainCanvasDocument = effectiveMotionScope === 'main' ? motion.animatedMainDocument : activeDocument;
  const componentCanvasDocument = effectiveMotionScope === 'component' ? motion.animatedMainDocument : componentDocument;

  return {
    effectiveMotionScope,
    activeMotionProject,
    activeMotionPage,
    activeMotionSelectedNodeIds,
    motionExportProject,
    motion,
    inspectorSelectedNode,
    inspectorSelectedNodes,
    motionAutoKeyBridge,
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying,
    effectiveMainAnimationTimeMs,
    mainCanvasDocument,
    componentCanvasDocument,
  };
}
