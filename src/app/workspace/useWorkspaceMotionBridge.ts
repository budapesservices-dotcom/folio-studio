import { useEffect, useMemo, useState } from 'preact/hooks';
import { getActivePage } from '../../core/document/project';
import type { DesignNode, DocumentRigPoseInput, FolioDocument, FolioProject } from '../../core/document/types';
import type { FacialAnimationInputsByRigId } from '../../engines/animation/evaluator/facialAnimationRuntime';
import type { DocumentRigsEvaluationResult } from '../../engines/rig';
import type { EditorTarget } from '../editorContext';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { ToolOperationExecutor } from '../toolOperationExecutor';
import { isComponentAnimationContextActive } from './animationWorkspaceModel';
import { createMotionAutoKeyBridge } from './motionAutoKeyBridge';
import { useAnimatedComponentsClock } from './useAnimatedComponentsClock';
import { useMotionPlayback, type MotionPlaybackController } from './useMotionPlayback';
import { useStateMachinePlayback, type StateMachinePlaybackController } from './useStateMachinePlayback';
import type { BoneAnimationTimelineProps } from './BoneAnimationTimeline';
import type { StateMachinePanelProps } from './StateMachinePanel';

const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});

interface InactiveRigEvaluation {
  readonly sourceDocument: FolioDocument;
  readonly document: FolioDocument;
  readonly rigs: DocumentRigsEvaluationResult | null;
}

function useInactiveRigEvaluation(
  sourceDocument: FolioDocument,
  inactive: boolean,
  rigPosesByRigId: Readonly<DocumentRigPoseInput>,
): InactiveRigEvaluation {
  const [evaluation, setEvaluation] = useState<InactiveRigEvaluation | null>(null);

  useEffect(() => {
    if (!inactive || !sourceDocument.rigs?.length) {
      setEvaluation({
        sourceDocument,
        document: sourceDocument,
        rigs: null,
      });
      return;
    }

    let cancelled = false;
    void import('../../engines/animation/evaluator/runtimeEvaluation')
      .then(({ evaluateDocumentWithRigsAtTime }) => {
        if (cancelled) return;
        const result = evaluateDocumentWithRigsAtTime(
          sourceDocument,
          undefined,
          0,
          rigPosesByRigId,
        );
        setEvaluation({
          sourceDocument,
          document: result.document,
          rigs: result.rigs,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error('[FOLIO] Inactive rig pose evaluation failed to preload.', error);
        setEvaluation({ sourceDocument, document: sourceDocument, rigs: null });
      });

    return () => {
      cancelled = true;
    };
  }, [sourceDocument, inactive, rigPosesByRigId]);

  return evaluation?.sourceDocument === sourceDocument
    ? evaluation
    : { sourceDocument, document: sourceDocument, rigs: null };
}

export interface UseWorkspaceMotionBridgeOptions {
  activeEditorId: EditorTarget;
  animationWorkspaceOpen?: boolean;
  pageRigModeActive?: boolean;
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
  /** Optional runtime rig pose input for Main Canvas page rigs. */
  mainRigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  /** Optional runtime rig pose input for Component Master canvas rigs. */
  componentRigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  /** Optional transient facial expression/viseme channels supplied by a workspace authoring surface. */
  facialAnimationInputsByRigId?: FacialAnimationInputsByRigId;
  /** Optional callback to clear transient live Pose Tool overrides for a workspace scope. */
  onClearTransientRigPoses?: (scope: EditorTarget, filter?: { rigId?: string; boneId?: string }) => void;
}

export function useWorkspaceMotionBridge(options: UseWorkspaceMotionBridgeOptions) {
  const {
    activeEditorId,
    animationWorkspaceOpen = false,
    pageRigModeActive = false,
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
    mainRigPosesByRigId = EMPTY_RIG_POSES,
    componentRigPosesByRigId = EMPTY_RIG_POSES,
    facialAnimationInputsByRigId,
    onClearTransientRigPoses,
  } = options;

  const effectiveMotionScope: EditorTarget = animationWorkspaceOpen ? 'component' : activeEditorId;
  const externalSurfaceOpen =
    isComponentAnimationContextActive(animationWorkspaceOpen, editingComponentId) ||
    (!animationWorkspaceOpen && activeEditorId === 'main' && Boolean(pageRigModeActive));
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

  const activeRigPosesByRigId =
    effectiveMotionScope === 'component' ? componentRigPosesByRigId : mainRigPosesByRigId;

  const clearActiveScopeRigPoses = useMemo(
    () =>
      onClearTransientRigPoses
        ? (filter?: { rigId?: string; boneId?: string }) =>
            onClearTransientRigPoses(effectiveMotionScope, filter)
        : undefined,
    [onClearTransientRigPoses, effectiveMotionScope],
  );

  const motion = useMotionPlayback({
    workspaceScope: effectiveMotionScope,
    scopeContextId: effectiveMotionScope === 'component' ? editingComponentId : activeMotionPage.id,
    externalSurfaceOpen,
    project: activeMotionProject,
    activePage: activeMotionPage,
    selectedNodeIds: activeMotionSelectedNodeIds,
    rigPosesByRigId: activeRigPosesByRigId,
    onClearTransientRigPoses: clearActiveScopeRigPoses,
    commandClient: activeMotionCommandClient,
    onNotice,
  });

  const stateMachine = useStateMachinePlayback({
    workspaceScope: effectiveMotionScope,
    scopeContextId: effectiveMotionScope === 'component' ? editingComponentId : activeMotionPage.id,
    surfaceActive: Boolean(motion.isMotionSurfaceActive),
    project: activeMotionProject,
    activePage: activeMotionPage,
    pageClips: motion.pageClips,
    rigPosesByRigId: activeRigPosesByRigId,
    facialAnimationInputsByRigId,
    commandClient: activeMotionCommandClient,
    onNotice,
  });

  const isLiveStateMachinePose = stateMachine.isLivePlaying && stateMachine.evaluatedDocument !== null;
  const isActiveMotionPose =
    isLiveStateMachinePose || (motion.isMotionSurfaceActive && (motion.previewActive || motion.isPlaying));
  const activeScopeEvaluatedDocument = isLiveStateMachinePose && stateMachine.evaluatedDocument
    ? stateMachine.evaluatedDocument
    : motion.animatedMainDocument;
  const activeScopeEvaluatedRigs = isLiveStateMachinePose
    ? stateMachine.evaluatedRigs
    : motion.evaluatedRigs;
  const animatedActiveNodesById = useMemo(
    () => (
      isActiveMotionPose
        ? new Map(activeScopeEvaluatedDocument.nodes.map((node) => [node.id, node]))
        : null
    ),
    [isActiveMotionPose, activeScopeEvaluatedDocument.nodes],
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
        getCanonicalNodeById: (nodeId) =>
          activeMotionCommandClient.getActiveAstView().getNode(nodeId) ?? canonicalNodesById.get(nodeId),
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
      activeMotionCommandClient,
      canonicalNodesById,
    ],
  );

  const {
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying,
    effectiveMainAnimationTimeMs,
  } = useAnimatedComponentsClock({
    document: activeDocument,
    nodes: activeDocument.nodes,
    components: mainProject.components,
    activeEditorId,
    animationWorkspaceOpen,
    motionOpen: Boolean(motion.isMotionSurfaceActive),
    motionPlaying: motion.isPlaying,
    motionPreviewActive: motion.previewActive,
    motionPlayheadMs: motion.playheadMs,
  });

  const inactiveMainRigEvaluation = useInactiveRigEvaluation(
    activeDocument,
    effectiveMotionScope !== 'main',
    mainRigPosesByRigId,
  );
  const inactiveComponentRigEvaluation = useInactiveRigEvaluation(
    componentDocument,
    effectiveMotionScope !== 'component',
    componentRigPosesByRigId,
  );

  const mainCanvasDocument =
    effectiveMotionScope === 'main' ? activeScopeEvaluatedDocument : inactiveMainRigEvaluation.document;
  const componentCanvasDocument =
    effectiveMotionScope === 'component' ? activeScopeEvaluatedDocument : inactiveComponentRigEvaluation.document;
  const evaluatedMainRigs =
    effectiveMotionScope === 'main' ? activeScopeEvaluatedRigs : inactiveMainRigEvaluation.rigs;
  const evaluatedComponentRigs =
    effectiveMotionScope === 'component' ? activeScopeEvaluatedRigs : inactiveComponentRigEvaluation.rigs;

  return {
    effectiveMotionScope,
    activeMotionProject,
    activeMotionPage,
    activeMotionSelectedNodeIds,
    motionExportProject,
    motion,
    stateMachine,
    inspectorSelectedNode,
    inspectorSelectedNodes,
    motionAutoKeyBridge,
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying,
    effectiveMainAnimationTimeMs,
    mainCanvasDocument,
    componentCanvasDocument,
    evaluatedMainRigs,
    evaluatedComponentRigs,
  };
}

export function buildMainPageRigDockProps(options: {
  pageRigModeActive: boolean;
  rigs: FolioDocument['rigs'];
  selectedRigId: string | null;
  selectedBoneId: string | null;
  activePosesByRigId: Readonly<DocumentRigPoseInput>;
  motion: MotionPlaybackController;
  stateMachine: StateMachinePlaybackController;
  onSelectRigAndBone: (rigId: string | null, boneId: string | null) => void;
  onCreateNewRig: () => void;
  onFocusStudio: () => void;
}): {
  pageRigTimeline: BoneAnimationTimelineProps | null;
  pageStateMachineTimeline: Omit<StateMachinePanelProps, 'modeSwitcher'> | null;
} {
  if (!options.pageRigModeActive) {
    return { pageRigTimeline: null, pageStateMachineTimeline: null };
  }
  const { motion, stateMachine, onFocusStudio } = options;
  return {
    pageRigTimeline: {
      workspaceScope: 'main',
      rigs: options.rigs ?? [],
      selectedRigId: options.selectedRigId,
      selectedBoneId: options.selectedBoneId,
      activePosesByRigId: options.activePosesByRigId,
      pageClips: motion.pageClips,
      activeClip: motion.activeClip,
      playheadMs: motion.playheadMs,
      isPlaying: motion.isPlaying,
      previewActive: motion.previewActive,
      onSelectRigAndBone: options.onSelectRigAndBone,
      onCreateNewRig: options.onCreateNewRig,
      onSelectClip: motion.selectClip,
      onCreateClip: motion.createNewClip,
      onDeleteClip: motion.deleteActiveClip,
      onUpdateClip: motion.updateClip,
      onCommitEdit: (desc) => motion.commitTimelineEdit?.(desc),
      onRecordBoneKeyframe: (rigId, boneId) => motion.recordBoneKeyframe?.(rigId, boneId),
      onRecordRigKeyframe: (rigId) => motion.recordRigKeyframe?.(rigId),
      onTogglePlay: motion.togglePlay,
      onStop: motion.stop,
      onGoToStart: () => (motion.goToStart ? motion.goToStart() : motion.seek(0)),
      onSeek: motion.seek,
      onFocusStudio,
    },
    pageStateMachineTimeline: {
      workspaceScope: 'main',
      pageClips: motion.pageClips,
      controller: stateMachine,
      onBeforeStartLivePlay: () => {
        if (motion.isPlaying) motion.stop();
      },
      onFocusStudio,
    },
  };
}

