import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  BoneJointType,
  BonePathPointWeights,
  BonePose,
  DocumentRigPoseInput,
  FolioDocument,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import { validateRigHierarchy } from '../../engines/rig/preparedRig';
import type { BonePropertiesPatch } from '../../engines/rig/rigAuthoring';
import type { DocumentRigsEvaluationResult } from '../../engines/rig/fkEvaluator';
import type { Point2D } from '../../engines/rig/affine2d';

type RigAuthoringRuntime = typeof import('../../engines/rig/rigAuthoring');
type PathSkinAuthoringRuntime = typeof import('../../engines/rig/pathSkinAuthoring');
type RigEditorRuntime = {
  readonly authoring: RigAuthoringRuntime;
  readonly pathSkin: PathSkinAuthoringRuntime;
};

let cachedRigEditorRuntime: RigEditorRuntime | null = null;
let rigEditorRuntimePromise: Promise<RigEditorRuntime> | null = null;

function preloadRigEditorRuntime(): Promise<RigEditorRuntime> {
  if (cachedRigEditorRuntime) return Promise.resolve(cachedRigEditorRuntime);
  if (!rigEditorRuntimePromise) {
    rigEditorRuntimePromise = Promise.all([
      import('../../engines/rig/rigAuthoring'),
      import('../../engines/rig/pathSkinAuthoring'),
    ]).then(([authoring, pathSkin]) => {
      const runtime = { authoring, pathSkin };
      cachedRigEditorRuntime = runtime;
      return runtime;
    }).catch((error: unknown) => {
      rigEditorRuntimePromise = null;
      throw error;
    });
  }
  return rigEditorRuntimePromise;
}

/** Load rig authoring modules before exposing a user-facing rig workspace. */
export function preloadRigEditorAuthoringRuntime(): Promise<void> {
  return preloadRigEditorRuntime().then(() => undefined);
}
export function useAnimationWorkspaceAfterRigPreload(
  openAnimationWorkspace: (options?: { activateComponentEditor?: boolean }) => void,
  onNotice: (message: string) => void,
): (options?: { activateComponentEditor?: boolean }) => void {
  return useCallback((options) => {
    void preloadRigEditorAuthoringRuntime()
      .then(() => openAnimationWorkspace(options))
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : 'Unknown Rig authoring loading error.';
        onNotice(`Animation / Rig tools could not be loaded. ${detail}`);
      });
  }, [openAnimationWorkspace, onNotice]);
}

import type { InstanceRigPoseMap } from '../../engines/canvas/artwork';
import type {
  CanvasRigEditorProps,
  CanvasRigIkFeedback,
} from '../../engines/canvas/BoneCanvasOverlay';
import type { CanvasToolId, WorkspaceToolMode } from '../../engines/canvas/tools/types';
import type { EditorTarget } from '../editorContext';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';

const JOINT_CYCLE: readonly BoneJointType[] = ['hinge', 'slider', 'free', 'fixed'];

export interface UseRigEditorControllerOptions {
  activeEditorId: EditorTarget;
  animationWorkspaceOpen: boolean;
  editingComponentId: string | null;
  activeCanvasToolId: CanvasToolId;
  mainDocument: FolioDocument;
  componentDocument: FolioDocument;
  mainSelectedNodeIds: readonly string[];
  componentSelectedNodeIds: readonly string[];
  mainCommandClient: MainCanvasCommandClient;
  componentCommandClient: MainCanvasCommandClient;
  evaluatedMainRigs: DocumentRigsEvaluationResult | null;
  evaluatedComponentRigs: DocumentRigsEvaluationResult | null;
  pageRigModeActive: boolean;
  setPageRigModeActive: (next: boolean | ((prev: boolean) => boolean)) => void;
  mainRigPosesByRigId: DocumentRigPoseInput;
  setMainRigPosesByRigId: (
    next: DocumentRigPoseInput | ((prev: DocumentRigPoseInput) => DocumentRigPoseInput),
  ) => void;
  componentRigPosesByRigId: DocumentRigPoseInput;
  setComponentRigPosesByRigId: (
    next: DocumentRigPoseInput | ((prev: DocumentRigPoseInput) => DocumentRigPoseInput),
  ) => void;
  /** Effective poses combining evaluated clip bone tracks + manual live drags. */
  effectiveMainRigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  effectiveComponentRigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  onNotice: (message: string) => void;
}

export function useRigEditorController({
  activeEditorId,
  animationWorkspaceOpen,
  editingComponentId,
  activeCanvasToolId,
  mainDocument,
  componentDocument,
  mainSelectedNodeIds,
  componentSelectedNodeIds,
  mainCommandClient,
  componentCommandClient,
  evaluatedMainRigs,
  evaluatedComponentRigs,
  pageRigModeActive,
  setPageRigModeActive,
  mainRigPosesByRigId,
  setMainRigPosesByRigId,
  componentRigPosesByRigId,
  setComponentRigPosesByRigId,
  effectiveMainRigPosesByRigId,
  effectiveComponentRigPosesByRigId,
  onNotice,
}: UseRigEditorControllerOptions) {
  const [leftPanelTab, setLeftPanelTab] = useState<'layers' | 'rig'>('layers');
  const [selectedRigIdByScope, setSelectedRigIdByScope] = useState<Record<EditorTarget, string | null>>({
    main: null,
    component: null,
  });
  const [selectedBoneIdByScope, setSelectedBoneIdByScope] = useState<Record<EditorTarget, string | null>>({
    main: null,
    component: null,
  });
  const [reparentSourceBoneId, setReparentSourceBoneId] = useState<string | null>(null);
  const [instanceRigPosesByPath, setInstanceRigPosesByPath] = useState<InstanceRigPoseMap>({});
  const [ikFeedbackByScope, setIkFeedbackByScope] = useState<
    Record<EditorTarget, CanvasRigIkFeedback | null>
  >({
    main: null,
    component: null,
  });

  const activeScope: EditorTarget = animationWorkspaceOpen ? 'component' : activeEditorId;
  const isComponentRigContext = Boolean(animationWorkspaceOpen && editingComponentId);
  const isPageRigContext = activeEditorId === 'main' && pageRigModeActive && !animationWorkspaceOpen;
  const workspaceToolMode: WorkspaceToolMode =
    isComponentRigContext || isPageRigContext ? 'animation' : 'design';

  const mainRigs = mainDocument.rigs ?? [];
  const componentRigs = componentDocument.rigs ?? [];
  const activeDocument = activeScope === 'component' ? componentDocument : mainDocument;
  const activeRigs = activeScope === 'component' ? componentRigs : mainRigs;
  const [rigEditorRuntimeReady, setRigEditorRuntimeReady] = useState(Boolean(cachedRigEditorRuntime));
  const rigEditorRuntimeRef = useRef<RigEditorRuntime | null>(cachedRigEditorRuntime);
  // A workspace may be opened only after the shared loader has completed.
  // Sync the module cache into this controller before its first interaction render.
  if (cachedRigEditorRuntime) rigEditorRuntimeRef.current = cachedRigEditorRuntime;
  useEffect(() => {
    if (
      !isComponentRigContext &&
      !isPageRigContext &&
      mainRigs.length === 0 &&
      componentRigs.length === 0
    ) return;
    let cancelled = false;
    void preloadRigEditorRuntime()
      .then((runtime) => {
        if (cancelled) return;
        rigEditorRuntimeRef.current = runtime;
        setRigEditorRuntimeReady(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const detail = error instanceof Error ? error.message : 'Unknown Rig authoring loading error.';
        onNotice(`Rig authoring tools could not be preloaded. ${detail}`);
      });
    return () => {
      cancelled = true;
    };
  }, [isComponentRigContext, isPageRigContext, mainRigs.length, componentRigs.length, onNotice]);

  const resolvedMainPoses = effectiveMainRigPosesByRigId ?? mainRigPosesByRigId;
  const resolvedComponentPoses = effectiveComponentRigPosesByRigId ?? componentRigPosesByRigId;
  const activePosesByRigId =
    activeScope === 'component' ? resolvedComponentPoses : resolvedMainPoses;
  const activeSelectedNodeIds =
    activeScope === 'component' ? componentSelectedNodeIds : mainSelectedNodeIds;

  // Auto-switch left panel tab contextually when entering/leaving Animation / Rig Mode.
  useEffect(() => {
    if (workspaceToolMode === 'animation') {
      setLeftPanelTab('rig');
    } else {
      setLeftPanelTab('layers');
      setReparentSourceBoneId(null);
    }
  }, [workspaceToolMode]);

  // Clear pending reparent source if tool changes away from reparent.
  useEffect(() => {
    if (activeCanvasToolId !== 'bone-reparent' && reparentSourceBoneId !== null) {
      setReparentSourceBoneId(null);
    }
  }, [activeCanvasToolId, reparentSourceBoneId]);

  // Reset transient component rig poses synchronously on Component Master switch.
  useLayoutEffect(() => {
    setComponentRigPosesByRigId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setReparentSourceBoneId(null);
  }, [editingComponentId]);

  // Reset transient page rig poses synchronously on Page switch or leaving Page Rig Mode.
  useLayoutEffect(() => {
    setMainRigPosesByRigId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setReparentSourceBoneId(null);
  }, [mainDocument.id, pageRigModeActive]);

  // Reconcile selected rig/bone IDs against actual documents (handles Undo/Redo, page switches, deletes).
  const resolvedMainSelection = useMemo(() => {
    if (mainRigs.length === 0) return { rigId: null, boneId: null };
    const rig =
      mainRigs.find((entry) => entry.id === selectedRigIdByScope.main) ?? mainRigs[0];
    const bone =
      selectedBoneIdByScope.main && rig.bones.some((b) => b.id === selectedBoneIdByScope.main)
        ? selectedBoneIdByScope.main
        : rig.bones[0]?.id ?? null;
    return { rigId: rig.id, boneId: bone };
  }, [mainRigs, selectedRigIdByScope.main, selectedBoneIdByScope.main]);

  const resolvedComponentSelection = useMemo(() => {
    if (componentRigs.length === 0) return { rigId: null, boneId: null };
    const rig =
      componentRigs.find((entry) => entry.id === selectedRigIdByScope.component) ?? componentRigs[0];
    const bone =
      selectedBoneIdByScope.component &&
      rig.bones.some((b) => b.id === selectedBoneIdByScope.component)
        ? selectedBoneIdByScope.component
        : rig.bones[0]?.id ?? null;
    return { rigId: rig.id, boneId: bone };
  }, [componentRigs, selectedRigIdByScope.component, selectedBoneIdByScope.component]);

  const activeSelectedRigId =
    activeScope === 'component' ? resolvedComponentSelection.rigId : resolvedMainSelection.rigId;
  const activeSelectedBoneId =
    activeScope === 'component' ? resolvedComponentSelection.boneId : resolvedMainSelection.boneId;

  const activeRig = useMemo(
    () => activeRigs.find((entry) => entry.id === activeSelectedRigId) ?? null,
    [activeRigs, activeSelectedRigId],
  );
  const activeBone = useMemo(
    () => activeRig?.bones.find((entry) => entry.id === activeSelectedBoneId) ?? null,
    [activeRig, activeSelectedBoneId],
  );

  const getScopeContext = useCallback(
    (scope: EditorTarget = activeScope) => ({
      scope,
      document: scope === 'component' ? componentDocument : mainDocument,
      rigs: scope === 'component' ? componentRigs : mainRigs,
      client: scope === 'component' ? componentCommandClient : mainCommandClient,
      selectedRigId:
        scope === 'component' ? resolvedComponentSelection.rigId : resolvedMainSelection.rigId,
      selectedBoneId:
        scope === 'component' ? resolvedComponentSelection.boneId : resolvedMainSelection.boneId,
      selectedNodeIds: scope === 'component' ? componentSelectedNodeIds : mainSelectedNodeIds,
      setPoses:
        scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId,
    }),
    [
      activeScope,
      componentDocument,
      mainDocument,
      componentRigs,
      mainRigs,
      componentCommandClient,
      mainCommandClient,
      resolvedComponentSelection,
      resolvedMainSelection,
      componentSelectedNodeIds,
      mainSelectedNodeIds,
    ],
  );

  const selectRigAndBone = useCallback(
    (rigId: string | null, boneId: string | null, scope: EditorTarget = activeScope) => {
      setSelectedRigIdByScope((prev) => (prev[scope] === rigId ? prev : { ...prev, [scope]: rigId }));
      setSelectedBoneIdByScope((prev) =>
        prev[scope] === boneId ? prev : { ...prev, [scope]: boneId },
      );
    },
    [activeScope],
  );

  const createNewRig = useCallback(
    (scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const centerX = Math.round(ctx.document.width * 0.5);
      const centerY = Math.round(ctx.document.height * 0.5);
      const { rig, rootBoneId } = rigEditorRuntimeRef.current!.authoring.createRigFromDrag(
        { x: centerX - 40, y: centerY },
        { x: centerX + 50, y: centerY },
        {
          name: `Rig ${ctx.rigs.length + 1}`,
          rootBoneName: 'Root Bone',
        },
      );
      const result = ctx.client.createRig(rig, `Create rig "${rig.name}"`);
      if (result.status === 'applied') {
        selectRigAndBone(rig.id, rootBoneId, scope);
        onNotice(`Created "${rig.name}" with Root Bone.`);
      }
    },
    [activeScope, getScopeContext, selectRigAndBone, onNotice],
  );

  const deleteRig = useCallback(
    (rigId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const result = ctx.client.deleteRig(rigId, `Delete rig "${rig.name}"`);
      if (result.status === 'applied') {
        ctx.setPoses((prev) => {
          if (!(rigId in prev)) return prev;
          const next = { ...prev };
          delete next[rigId];
          return next;
        });
        onNotice(`Deleted rig "${rig.name}".`);
      }
    },
    [activeScope, getScopeContext, onNotice],
  );

  const updateRig = useCallback(
    (rig: RigDefinition, description: string, coalesceKey?: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      ctx.client.updateRig(rig, description, coalesceKey);
    },
    [activeScope, getScopeContext],
  );

  const commitRigEdit = useCallback(
    (scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      ctx.client.commitEdit('Commit rig edit');
    },
    [activeScope, getScopeContext],
  );

  const createBoneFromDrag = useCallback(
    (
      start: Point2D,
      end: Point2D,
      options?: { rigId?: string | null; parentBoneId?: string | null },
      scope: EditorTarget = activeScope,
    ) => {
      const ctx = getScopeContext(scope);
      const targetRigId = options?.rigId ?? ctx.selectedRigId;
      const existingRig = targetRigId ? ctx.rigs.find((entry) => entry.id === targetRigId) : null;
      if (!existingRig) {
        const { rig, rootBoneId } = rigEditorRuntimeRef.current!.authoring.createRigFromDrag(start, end, {
          name: `Rig ${ctx.rigs.length + 1}`,
          rootBoneName: 'Root Bone',
        });
        const rootBone = rig.bones.find((b) => b.id === rootBoneId);
        const result = ctx.client.createRig(rig, `Create rig "${rig.name}"`);
        if (result.status === 'applied') {
          selectRigAndBone(rig.id, rootBoneId, scope);
          onNotice(`Created "${rig.name}" with "${rootBone?.name ?? 'Root Bone'}".`);
        }
        return;
      }

      const parentBoneId =
        options?.parentBoneId && existingRig.bones.some((b) => b.id === options.parentBoneId)
          ? options.parentBoneId
          : ctx.selectedBoneId && existingRig.bones.some((b) => b.id === ctx.selectedBoneId)
            ? ctx.selectedBoneId
            : existingRig.rootBoneId;

      const { rig: nextRig, boneId } = rigEditorRuntimeRef.current!.authoring.addBoneToRigFromDrag(existingRig, start, end, { parentBoneId });
      const createdBone = nextRig.bones.find((b) => b.id === boneId);
      const result = ctx.client.updateRig(nextRig, `Create bone "${createdBone?.name ?? 'Bone'}"`);
      if (result.status === 'applied') {
        selectRigAndBone(nextRig.id, boneId, scope);
        onNotice(`Added "${createdBone?.name ?? 'Bone'}" to "${nextRig.name}".`);
      }
    },
    [activeScope, getScopeContext, selectRigAndBone, onNotice],
  );

  const addChildBone = useCallback(
    (rigId: string, parentBoneId: string | null, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const { rig: nextRig, boneId } = rigEditorRuntimeRef.current!.authoring.addBoneToHierarchy(rig, parentBoneId, 'child');
      const createdBone = nextRig.bones.find((b) => b.id === boneId);
      const result = ctx.client.updateRig(nextRig, `Add child bone "${createdBone?.name ?? 'Bone'}"`);
      if (result.status === 'applied') {
        selectRigAndBone(nextRig.id, boneId, scope);
      }
    },
    [activeScope, getScopeContext, selectRigAndBone],
  );

  const addSiblingBone = useCallback(
    (rigId: string, referenceBoneId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      const refBone = rig?.bones.find((entry) => entry.id === referenceBoneId);
      if (!rig || !refBone) return;
      const { rig: nextRig, boneId } = rigEditorRuntimeRef.current!.authoring.addBoneToHierarchy(rig, referenceBoneId, 'sibling');
      const createdBone = nextRig.bones.find((b) => b.id === boneId);
      const result = ctx.client.updateRig(nextRig, `Add sibling bone "${createdBone?.name ?? 'Bone'}"`);
      if (result.status === 'applied') {
        selectRigAndBone(nextRig.id, boneId, scope);
      }
    },
    [activeScope, getScopeContext, selectRigAndBone],
  );

  const updateBoneProps = useCallback(
    (
      rigId: string,
      boneId: string,
      patch: BonePropertiesPatch,
      description = 'Update bone properties',
      coalesceKey?: string,
      scope: EditorTarget = activeScope,
    ) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const nextRig = rigEditorRuntimeRef.current!.authoring.updateBoneProperties(rig, boneId, patch);
      ctx.client.updateRig(nextRig, description, coalesceKey);
    },
    [activeScope, getScopeContext],
  );

  const cycleBoneJoint = useCallback(
    (rigId: string, boneId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      const bone = rig?.bones.find((entry) => entry.id === boneId);
      if (!rig || !bone) return;
      selectRigAndBone(rigId, boneId, scope);
      const currentIdx = JOINT_CYCLE.indexOf(bone.joint.type);
      const nextType = JOINT_CYCLE[(currentIdx + 1) % JOINT_CYCLE.length];
      const nextRig = rigEditorRuntimeRef.current!.authoring.updateBoneProperties(rig, boneId, {
        joint: rigEditorRuntimeRef.current!.authoring.buildDefaultJointConfig(nextType),
      });
      ctx.client.updateRig(nextRig, `Change "${bone.name}" joint to ${nextType}`);
      onNotice(`"${bone.name}" joint set to ${nextType}.`);
    },
    [activeScope, getScopeContext, selectRigAndBone, onNotice],
  );

  const reparentBone = useCallback(
    (
      rigId: string,
      boneId: string,
      newParentBoneId: string | null,
      scope: EditorTarget = activeScope,
    ): boolean => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return false;
      const result = rigEditorRuntimeRef.current!.authoring.reparentBonePreserveRestPose(rig, boneId, newParentBoneId);
      if (!result.ok) {
        onNotice(result.reason ?? 'Unable to reparent bone.');
        return false;
      }
      const cmd = ctx.client.updateRig(result.rig, 'Reparent bone');
      if (cmd.status === 'applied') {
        const boneName = rig.bones.find((b) => b.id === boneId)?.name ?? 'Bone';
        const parentName = newParentBoneId
          ? rig.bones.find((b) => b.id === newParentBoneId)?.name ?? 'Parent'
          : 'Root';
        onNotice(`Reparented "${boneName}" under ${parentName}.`);
        return true;
      }
      return false;
    },
    [activeScope, getScopeContext, onNotice],
  );

  const handleReparentBoneClick = useCallback(
    (rigId: string, targetBoneId: string | null, scope: EditorTarget = activeScope) => {
      if (!reparentSourceBoneId) {
        if (!targetBoneId) return;
        selectRigAndBone(rigId, targetBoneId, scope);
        setReparentSourceBoneId(targetBoneId);
        onNotice('Select a target parent bone (or click empty canvas to detach to root).');
        return;
      }
      if (targetBoneId === reparentSourceBoneId) {
        setReparentSourceBoneId(null);
        onNotice('Cancelled bone reparenting.');
        return;
      }
      reparentBone(rigId, reparentSourceBoneId, targetBoneId, scope);
      setReparentSourceBoneId(null);
    },
    [activeScope, reparentSourceBoneId, selectRigAndBone, reparentBone, onNotice],
  );

  const deleteBone = useCallback(
    (
      rigId: string,
      boneId: string,
      strategy: 'reparent-children' | 'delete-subtree' = 'reparent-children',
      scope: EditorTarget = activeScope,
    ) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const bone = rig.bones.find((entry) => entry.id === boneId);
      if (!bone) return;
      const impact = rigEditorRuntimeRef.current!.authoring.getBoneDeletionImpact(rig, boneId, strategy);
      const deleted = rigEditorRuntimeRef.current!.authoring.deleteBoneSafely(rig, boneId, strategy);
      if (deleted.deleteRig) {
        const res = ctx.client.deleteRig(rigId, `Delete rig "${rig.name}" (last bone removed)`);
        if (res.status === 'applied') {
          ctx.setPoses((prev) => {
            if (!(rigId in prev)) return prev;
            const next = { ...prev };
            delete next[rigId];
            return next;
          });
          onNotice(`Removed last bone and deleted rig "${rig.name}".`);
        }
        return;
      }
      if (!deleted.nextRig) return;
      const res = ctx.client.updateRig(deleted.nextRig, `Delete bone "${bone.name}"`);
      if (res.status === 'applied') {
        ctx.setPoses((prev) => {
          const rigPoses = prev[rigId];
          if (!rigPoses) return prev;
          const nextRigPoses = { ...rigPoses };
          let changed = false;
          for (const removedId of deleted.deletedBoneIds) {
            if (removedId in nextRigPoses) {
              delete nextRigPoses[removedId];
              changed = true;
            }
          }
          if (!changed) return prev;
          return { ...prev, [rigId]: nextRigPoses };
        });
        const nextSelectedId =
          bone.parentBoneId && deleted.nextRig.bones.some((b) => b.id === bone.parentBoneId)
            ? bone.parentBoneId
            : deleted.nextRig.rootBoneId;
        selectRigAndBone(rigId, nextSelectedId, scope);
        if (impact.affectedBindingCount > 0) {
          onNotice(
            `Deleted "${bone.name}" and detached ${impact.affectedBindingCount} object binding${impact.affectedBindingCount === 1 ? '' : 's'}.`,
          );
        } else {
          onNotice(`Deleted bone "${bone.name}".`);
        }
      }
    },
    [activeScope, getScopeContext, selectRigAndBone, onNotice],
  );

  const updateRootAnchor = useCallback(
    (
      rigId: string,
      patch: Partial<{ x: number; y: number; rotationDeg: number; pinned: boolean }>,
      coalesceKey?: string,
      scope: EditorTarget = activeScope,
    ) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const nextRig = rigEditorRuntimeRef.current!.authoring.updateRigRootAnchor(rig, patch);
      ctx.client.updateRig(nextRig, `Update root anchor for "${rig.name}"`, coalesceKey);
    },
    [activeScope, getScopeContext],
  );

  const toggleRootAnchorPinned = useCallback(
    (rigId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const nextPinned = !rig.rootAnchor.pinned;
      updateRootAnchor(rigId, { pinned: nextPinned }, undefined, scope);
      onNotice(nextPinned ? `Pinned root anchor on "${rig.name}".` : `Unpinned root anchor on "${rig.name}".`);
    },
    [activeScope, getScopeContext, updateRootAnchor, onNotice],
  );

  const bindNode = useCallback(
    (rigId: string, boneId: string, nodeId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      const bone = rig?.bones.find((entry) => entry.id === boneId);
      const node = ctx.document.nodes.find((entry) => entry.id === nodeId);
      if (!rig || !bone || !node) {
        onNotice('Select a bone and a valid Canvas layer to bind.');
        return;
      }
      const bindResult = rigEditorRuntimeRef.current!.authoring.bindNodeToBone(rig, boneId, node);
      if (!bindResult.ok) {
        if (bindResult.reason) onNotice(bindResult.reason);
        return;
      }
      const res = ctx.client.updateRig(bindResult.rig, `Bind "${node.name}" to "${bone.name}"`);
      if (res.status === 'applied') {
        onNotice(`Bound "${node.name}" to "${bone.name}".`);
      }
    },
    [activeScope, getScopeContext, onNotice],
  );

  const updatePathSkinWeights = useCallback(
    (
      rigId: string,
      nodeId: string,
      pointWeights: readonly BonePathPointWeights[],
      scope: EditorTarget = activeScope,
    ) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      const node = ctx.document.nodes.find((entry) => entry.id === nodeId);
      if (!rig || !node || node.type !== 'path') {
        onNotice('Path Skin Weights requires a valid PathNode and active rig.');
        return;
      }

      const conflictingRig = ctx.rigs.find((candidate) =>
        candidate.id !== rigId && (
          candidate.bindings.some((binding) => binding.targetNodeId === nodeId)
          || candidate.pathSkinBindings?.some((binding) => binding.targetNodeId === nodeId)
        ),
      );
      if (conflictingRig) {
        onNotice(`"${node.name}" is already owned by another rig ("${conflictingRig.name}").`);
        return;
      }

      const result = rigEditorRuntimeRef.current!.pathSkin.bindPathPointsToRig(rig, node, [...pointWeights]);
      if (!result.ok) {
        if (result.reason) onNotice(result.reason);
        return;
      }
      ctx.client.updateRig(result.rig, `Update Path Skin Weights for "${node.name}"`);
    },
    [activeScope, getScopeContext, onNotice],
  );

  const unbindPathSkin = useCallback(
    (rigId: string, nodeId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const result = rigEditorRuntimeRef.current!.pathSkin.unbindPathFromRig(rig, nodeId);
      if (!result.removed) {
        onNotice('This PathNode has no skin binding in the active rig.');
        return;
      }
      ctx.client.updateRig(result.rig, `Unbind Path Skin "${nodeId}"`);
    },
    [activeScope, getScopeContext, onNotice],
  );

  const bindNodeToSelectedBone = useCallback(
    (nodeId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      if (!ctx.selectedRigId || !ctx.selectedBoneId) {
        onNotice('Select a bone first before binding an object.');
        return;
      }
      bindNode(ctx.selectedRigId, ctx.selectedBoneId, nodeId, scope);
    },
    [activeScope, getScopeContext, bindNode, onNotice],
  );

  const unbindNode = useCallback(
    (rigId: string, nodeId: string, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      const rig = ctx.rigs.find((entry) => entry.id === rigId);
      if (!rig) return;
      const unbindResult = rigEditorRuntimeRef.current!.authoring.unbindNodeFromRig(rig, nodeId);
      if (!unbindResult.removed) {
        onNotice('Object is not bound to this rig.');
        return;
      }
      const nodeName = ctx.document.nodes.find((n) => n.id === nodeId)?.name ?? nodeId;
      const res = ctx.client.updateRig(unbindResult.rig, `Unbind "${nodeName}"`);
      if (res.status === 'applied') {
        onNotice(`Unbound "${nodeName}" from "${rig.name}".`);
      }
    },
    [activeScope, getScopeContext, onNotice],
  );

  const unbindNodeOrBone = useCallback(
    (target: { nodeId?: string; rigId?: string; boneId?: string }, scope: EditorTarget = activeScope) => {
      const ctx = getScopeContext(scope);
      if (target.nodeId) {
        const ownerRig = ctx.rigs.find((rig) =>
          rig.bindings.some((binding) => binding.targetNodeId === target.nodeId),
        );
        if (!ownerRig) {
          onNotice('Clicked object has no bone binding.');
          return;
        }
        unbindNode(ownerRig.id, target.nodeId, scope);
        return;
      }
      if (target.rigId && target.boneId) {
        const rig = ctx.rigs.find((entry) => entry.id === target.rigId);
        if (!rig) return;
        const unbindAll = rigEditorRuntimeRef.current!.authoring.unbindAllNodesFromBone(rig, target.boneId);
        if (unbindAll.removedCount === 0) {
          onNotice('Selected bone has no bound objects.');
          return;
        }
        const boneName = rig.bones.find((b) => b.id === target.boneId)?.name ?? 'Bone';
        const res = ctx.client.updateRig(unbindAll.rig, `Unbind all objects from "${boneName}"`);
        if (res.status === 'applied') {
          onNotice(`Unbound all objects from "${boneName}".`);
        }
      }
    },
    [activeScope, getScopeContext, unbindNode, onNotice],
  );

  const updateLiveBonePose = useCallback(
    (rigId: string, boneId: string, pose: BonePose, scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      setter((prev) => ({
        ...prev,
        [rigId]: {
          ...(prev[rigId] ?? {}),
          [boneId]: pose,
        },
      }));
    },
    [activeScope],
  );

  const updateLiveRigPose = useCallback(
    (rigId: string, poses: RigPoseMap, scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      const isEmpty = Object.keys(poses).length === 0;
      setter((prev) => {
        if (isEmpty) {
          if (!(rigId in prev)) return prev;
          const next = { ...prev };
          delete next[rigId];
          return next;
        }
        return {
          ...prev,
          [rigId]: { ...poses },
        };
      });
    },
    [activeScope],
  );

  const updateIkFeedback = useCallback(
    (feedback: CanvasRigIkFeedback | null, scope: EditorTarget = activeScope) => {
      setIkFeedbackByScope((prev) =>
        prev[scope] === feedback ? prev : { ...prev, [scope]: feedback },
      );
    },
    [activeScope],
  );

  const resetBonePose = useCallback(
    (rigId: string, boneId: string, scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      const evaluated = scope === 'component' ? evaluatedComponentRigs : evaluatedMainRigs;
      const evalBone = evaluated?.resultsByRigId[rigId]?.bonesById[boneId];
      const hasEvaluatedNonRest = Boolean(
        evalBone &&
          (Math.abs(evalBone.clampedLocalPose.rotationDeg) > 1e-4 ||
            Math.abs(evalBone.clampedLocalPose.translateX) > 1e-4 ||
            Math.abs(evalBone.clampedLocalPose.translateY) > 1e-4 ||
            Math.abs(evalBone.clampedLocalPose.stretch - 1) > 1e-4 ||
            Math.abs(evalBone.clampedLocalPose.squashScaleY - 1) > 1e-4),
      );
      setter((prev) => {
        const rigPoses = prev[rigId];
        if (!hasEvaluatedNonRest) {
          if (!rigPoses || !(boneId in rigPoses)) return prev;
          const nextRigPoses = { ...rigPoses };
          delete nextRigPoses[boneId];
          return { ...prev, [rigId]: nextRigPoses };
        }
        return {
          ...prev,
          [rigId]: {
            ...(rigPoses ?? {}),
            [boneId]: {
              rotationDeg: 0,
              translateX: 0,
              translateY: 0,
              slide: 0,
              stretch: 1,
              squashStrength: 1,
            },
          },
        };
      });
    },
    [activeScope, evaluatedMainRigs, evaluatedComponentRigs],
  );

  const resetRigPose = useCallback(
    (rigId: string, scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      const evaluated = scope === 'component' ? evaluatedComponentRigs : evaluatedMainRigs;
      const evalRig = evaluated?.resultsByRigId[rigId];
      const neutralOverrides: Record<string, BonePose> = {};
      if (evalRig) {
        for (const boneState of Object.values(evalRig.bonesById)) {
          const p = boneState.clampedLocalPose;
          if (
            Math.abs(p.rotationDeg) > 1e-4 ||
            Math.abs(p.translateX) > 1e-4 ||
            Math.abs(p.translateY) > 1e-4 ||
            Math.abs(p.stretch - 1) > 1e-4 ||
            Math.abs(p.squashScaleY - 1) > 1e-4
          ) {
            neutralOverrides[boneState.boneId] = {
              rotationDeg: 0,
              translateX: 0,
              translateY: 0,
              slide: 0,
              stretch: 1,
              squashStrength: 1,
            };
          }
        }
      }
      const hasClipOverrides = Object.keys(neutralOverrides).length > 0;
      setter((prev) => {
        if (!hasClipOverrides) {
          if (!(rigId in prev)) return prev;
          const next = { ...prev };
          delete next[rigId];
          return next;
        }
        return {
          ...prev,
          [rigId]: neutralOverrides,
        };
      });
      setIkFeedbackByScope((prev) =>
        prev[scope]?.rigId === rigId ? { ...prev, [scope]: null } : prev,
      );
      onNotice('Reset rig to rest pose.');
    },
    [activeScope, evaluatedMainRigs, evaluatedComponentRigs, onNotice],
  );

  const resetAllPoses = useCallback(
    (scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      setter({});
      setIkFeedbackByScope((prev) => (prev[scope] === null ? prev : { ...prev, [scope]: null }));
      onNotice('Reset all rigs to rest pose.');
    },
    [activeScope, onNotice],
  );

  const clearManualPoses = useCallback(
    (scope: EditorTarget = activeScope) => {
      const setter = scope === 'component' ? setComponentRigPosesByRigId : setMainRigPosesByRigId;
      setter({});
      setIkFeedbackByScope((prev) => (prev[scope] === null ? prev : { ...prev, [scope]: null }));
    },
    [activeScope],
  );

  const updateInstanceRigPose = useCallback(
    (instancePath: string, rigId: string, boneId: string, pose: BonePose) => {
      setInstanceRigPosesByPath((prev) => ({
        ...prev,
        [instancePath]: {
          ...(prev[instancePath] ?? {}),
          [rigId]: {
            ...(prev[instancePath]?.[rigId] ?? {}),
            [boneId]: pose,
          },
        },
      }));
    },
    [],
  );

  const updateInstanceRigPoseMap = useCallback(
    (instancePath: string, rigId: string, poses: RigPoseMap) => {
      setInstanceRigPosesByPath((prev) => ({
        ...prev,
        [instancePath]: {
          ...(prev[instancePath] ?? {}),
          [rigId]: { ...poses },
        },
      }));
    },
    [],
  );

  const resetInstanceRigPoses = useCallback(
    (instancePath: string) => {
      setInstanceRigPosesByPath((prev) => {
        if (!(instancePath in prev)) return prev;
        const next = { ...prev };
        delete next[instancePath];
        return next;
      });
      onNotice('Reset component instance rig pose.');
    },
    [onNotice],
  );

  const activeRigHasLivePose = useMemo(
    () => Boolean(activeRig && rigEditorRuntimeRef.current?.authoring.hasNonRestPose(activePosesByRigId, activeRig.id)),
    [activeRig, activePosesByRigId, rigEditorRuntimeReady],
  );

  const canUseIkTool = useMemo(() => {
    if (!activeRig || !activeBone) return false;
    return validateRigHierarchy(activeRig).valid;
  }, [activeRig, activeBone]);

  const activeIkFeedback = ikFeedbackByScope[activeScope];

  useLayoutEffect(() => {
    if (activeCanvasToolId !== 'bone-ik') {
      setIkFeedbackByScope((prev) =>
        prev.main === null && prev.component === null ? prev : { main: null, component: null },
      );
    }
  }, [activeCanvasToolId]);

  useLayoutEffect(() => {
    setIkFeedbackByScope((prev) => {
      const current = prev[activeScope];
      if (!current) return prev;
      if (current.rigId !== activeSelectedRigId || current.endEffectorBoneId !== activeSelectedBoneId) {
        return { ...prev, [activeScope]: null };
      }
      return prev;
    });
  }, [activeScope, activeSelectedRigId, activeSelectedBoneId]);

  const buildCanvasRigEditorProps = useCallback(
    (scope: EditorTarget): CanvasRigEditorProps => {
      const isMain = scope === 'main';
      const rigs = isMain ? mainRigs : componentRigs;
      const evaluatedRigs = isMain ? evaluatedMainRigs : evaluatedComponentRigs;
      const selection = isMain ? resolvedMainSelection : resolvedComponentSelection;
      const active = isMain ? isPageRigContext : isComponentRigContext;
      const poses = isMain ? resolvedMainPoses : resolvedComponentPoses;
      return {
        active,
        rigs,
        evaluatedRigs,
        selectedRigId: selection.rigId,
        selectedBoneId: selection.boneId,
        reparentSourceBoneId: activeScope === scope ? reparentSourceBoneId : null,
        activePosesByRigId: poses,
        onSelectBone: (rigId, boneId) => selectRigAndBone(rigId, boneId, scope),
        onCreateBoneFromDrag: (start, end, opts) => createBoneFromDrag(start, end, opts, scope),
        onUpdateRig: (rig, desc, coalesceKey) => updateRig(rig, desc, coalesceKey, scope),
        onCycleBoneJoint: (rigId, boneId) => cycleBoneJoint(rigId, boneId, scope),
        onReparentBoneClick: (rigId, targetBoneId) => handleReparentBoneClick(rigId, targetBoneId, scope),
        onBindNodeToSelectedBone: (nodeId) => bindNodeToSelectedBone(nodeId, scope),
        onUnbindNodeOrBone: (target) => unbindNodeOrBone(target, scope),
        onUpdateLiveBonePose: (rigId, boneId, pose) => updateLiveBonePose(rigId, boneId, pose, scope),
        onUpdateLiveRigPose: (rigId, rigPoses) => updateLiveRigPose(rigId, rigPoses, scope),
        ikFeedback: ikFeedbackByScope[scope],
        onUpdateIkFeedback: (feedback) => updateIkFeedback(feedback, scope),
        onToggleRootAnchorPinned: (rigId) => toggleRootAnchorPinned(rigId, scope),
        onCommitRigEdit: () => commitRigEdit(scope),
        onNotice,
      };
    },
    [
      mainRigs,
      componentRigs,
      evaluatedMainRigs,
      evaluatedComponentRigs,
      resolvedMainSelection,
      resolvedComponentSelection,
      isPageRigContext,
      isComponentRigContext,
      resolvedMainPoses,
      resolvedComponentPoses,
      activeScope,
      reparentSourceBoneId,
      selectRigAndBone,
      createBoneFromDrag,
      updateRig,
      cycleBoneJoint,
      handleReparentBoneClick,
      bindNodeToSelectedBone,
      unbindNodeOrBone,
      updateLiveBonePose,
      updateLiveRigPose,
      ikFeedbackByScope,
      updateIkFeedback,
      toggleRootAnchorPinned,
      commitRigEdit,
      onNotice,
    ],
  );

  const mainCanvasRigEditorProps = useMemo(
    () => buildCanvasRigEditorProps('main'),
    [buildCanvasRigEditorProps],
  );
  const componentCanvasRigEditorProps = useMemo(
    () => buildCanvasRigEditorProps('component'),
    [buildCanvasRigEditorProps],
  );

  const disabledAnimationToolIds = useMemo(
    () =>
      workspaceToolMode === 'animation' && !canUseIkTool
        ? new Set<CanvasToolId>(['bone-ik'])
        : undefined,
    [workspaceToolMode, canUseIkTool],
  );
  const disabledAnimationToolReasons = useMemo(
    () =>
      disabledAnimationToolIds
        ? ({ 'bone-ik': 'Select a bone in a valid rig to enable IK.' } as const)
        : undefined,
    [disabledAnimationToolIds],
  );

  const togglePageRigMode = useCallback(() => {
    if (pageRigModeActive) {
      setPageRigModeActive(false);
      return;
    }
    // Do not expose Animation tools until their authoring callbacks are usable.
    void preloadRigEditorRuntime()
      .then((runtime) => {
        rigEditorRuntimeRef.current = runtime;
        setRigEditorRuntimeReady(true);
        setPageRigModeActive(true);
      })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : 'Unknown Rig authoring loading error.';
        onNotice(`Rig authoring tools could not be loaded. ${detail}`);
      });
  }, [pageRigModeActive, setPageRigModeActive, onNotice]);

  return {
    activeScope,
    workspaceToolMode,
    pageRigModeActive,
    setPageRigModeActive,
    togglePageRigMode,
    leftPanelTab,
    setLeftPanelTab,
    rigPanelAvailable:
      rigEditorRuntimeReady && (workspaceToolMode === 'animation' || activeRigs.length > 0),
    rigEditorRuntimeReady,
    activeDocument,
    activeRigs,
    activeRig,
    activeBone,
    activeSelectedRigId,
    activeSelectedBoneId,
    activeSelectedNodeIds,
    activePosesByRigId,
    activeRigHasLivePose,
    canUseIkTool,
    disabledAnimationToolIds,
    disabledAnimationToolReasons,
    activeIkFeedback,
    mainRigPosesByRigId,
    componentRigPosesByRigId,
    instanceRigPosesByPath,
    reparentSourceBoneId,
    selectRigAndBone,
    createNewRig,
    deleteRig,
    updateRig,
    commitRigEdit,
    createBoneFromDrag,
    addChildBone,
    addSiblingBone,
    updateBoneProps,
    cycleBoneJoint,
    reparentBone,
    deleteBone,
    updateRootAnchor,
    toggleRootAnchorPinned,
    bindNode,
    bindNodeToSelectedBone,
    updatePathSkinWeights,
    unbindPathSkin,
    unbindNode,
    unbindNodeOrBone,
    updateLiveBonePose,
    updateLiveRigPose,
    updateIkFeedback,
    resetBonePose,
    resetRigPose,
    resetAllPoses,
    clearManualPoses,
    updateInstanceRigPose,
    updateInstanceRigPoseMap,
    resetInstanceRigPoses,
    mainCanvasRigEditorProps,
    componentCanvasRigEditorProps,
  };
}

export type RigEditorController = ReturnType<typeof useRigEditorController>;
