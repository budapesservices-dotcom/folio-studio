import { describe, expect, it } from 'vitest';
import {
  createComponentCanvasBufferProject,
  createComponentCanvasSyncAction,
} from '../src/app/componentCanvasSync';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import {
  BONE_KEYFRAME_TIME_PRECISION_MS,
  clampBoneTracksToDuration,
  cleanupBoneTracksForDeletedRig,
  cleanupBoneTracksForUpdatedRig,
  normalizeBoneKeyframeTimeMs,
  normalizeBoneTrackKeyframes,
  normalizeClipDurationMs,
  recoverLegacyBoneTracksOnRawClips,
} from '../src/core/document/boneAnimationModel';
import { createInitialProject } from '../src/core/document/factory';
import {
  clearProjectRecoveryReport,
  getProjectRecoveryReport,
  migrateProjectToV2,
  migrateProjectToV2WithReport,
} from '../src/core/document/migrations';
import { getActivePage } from '../src/core/document/project';
import type {
  AnimationClip,
  BoneAnimationKeyframe,
  ComponentDefinition,
  FolioPage,
  FolioProject,
  RectNode,
  RigDefinition,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import {
  createAnimationClip,
  evaluateClipBonePosesAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
  moveBoneKeyframeInClip,
  pasteBoneKeyframesInClip,
  recordRigPoseSnapshotInClip,
  updateBoneKeyframeInClip,
  updateClipSettings,
  upsertBoneKeyframeInClip,
} from '../src/engines/animation';
import {
  documentHasAnyAnimations,
  getEffectivePageAnimationDurationMs,
} from '../src/engines/animation/svgExport';
import { resolveActiveExportPageClips } from '../src/engines/animation/videoExport';
import { analyzeProjectHealth } from '../src/engines/diagnostics/studioProfiler';
import {
  addBoneToHierarchy,
  bindNodeToBone,
  createRigFromDrag,
  deleteBoneSafely,
  hasNonRestPose,
  updateBoneProperties,
} from '../src/engines/rig';

function createThreeBoneChainRig(name = 'Chain Rig'): {
  rig: RigDefinition;
  rootId: string;
  midId: string;
  tipId: string;
} {
  const created = createRigFromDrag(
    { x: 100, y: 120 },
    { x: 180, y: 120 },
    { name, rootBoneName: 'Root' },
  );
  const mid = addBoneToHierarchy(created.rig, created.rootBoneId, 'child', {
    name: 'Mid',
    length: 70,
    jointType: 'hinge',
  });
  const tip = addBoneToHierarchy(mid.rig, mid.boneId, 'child', {
    name: 'Tip',
    length: 50,
    jointType: 'hinge',
  });
  return {
    rig: tip.rig,
    rootId: created.rootBoneId,
    midId: mid.boneId,
    tipId: tip.boneId,
  };
}

function buildMultiScopeFixture(): {
  project: FolioProject;
  page1Id: string;
  page2Id: string;
  comp1Id: string;
  comp2Id: string;
  page1Rig: ReturnType<typeof createThreeBoneChainRig>;
  page2Rig: ReturnType<typeof createThreeBoneChainRig>;
  comp1Rig: ReturnType<typeof createThreeBoneChainRig>;
  comp2Rig: ReturnType<typeof createThreeBoneChainRig>;
  page1Clip: AnimationClip;
  page2Clip: AnimationClip;
  comp1Clip: AnimationClip;
  comp2Clip: AnimationClip;
} {
  const base = createInitialProject();
  const page1 = getActivePage(base);
  const page1Rig = createThreeBoneChainRig('Page 1 Rig');
  const page2Rig = createThreeBoneChainRig('Page 2 Rig');
  const comp1Rig = createThreeBoneChainRig('Comp 1 Rig');
  const comp2Rig = createThreeBoneChainRig('Comp 2 Rig');

  const armRect: RectNode = {
    id: 'rect-stage6-arm',
    type: 'rect',
    name: 'Arm Rect',
    parentId: null,
    x: 100,
    y: 106,
    width: 90,
    height: 28,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#f59e0b', stroke: '#ffffff', strokeWidth: 1 },
  };

  page1Rig.rig = bindNodeToBone(page1Rig.rig, page1Rig.rootId, armRect).rig;

  const page2Id = 'page-secondary-2c1';
  const page2: FolioPage = {
    id: page2Id,
    name: 'Second Page',
    route: '/second',
    document: {
      ...page1.document,
      id: 'doc-page-2',
      name: 'Second Page',
      nodes: [armRect],
      rigs: [page2Rig.rig],
    },
  };

  const makeClipForRig = (
    pageId: string,
    name: string,
    rig: ReturnType<typeof createThreeBoneChainRig>,
  ): AnimationClip => {
    let clip = createAnimationClip({ pageId, name, durationMs: 1200, autoplay: true, loop: true });
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.rootId, 0, { rotationDeg: 0 }).clip;
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.rootId, 600, { rotationDeg: 30 }).clip;
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.midId, 0, { rotationDeg: 0 }).clip;
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.midId, 600, { rotationDeg: 45 }).clip;
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.tipId, 0, { rotationDeg: 0 }).clip;
    clip = upsertBoneKeyframeInClip(clip, rig.rig.id, rig.tipId, 600, { rotationDeg: 60 }).clip;
    return clip;
  };

  const page1Clip = makeClipForRig(page1.id, 'Page 1 Bone Clip', page1Rig);
  const page2Clip = makeClipForRig(page2Id, 'Page 2 Bone Clip', page2Rig);
  const comp1Id = 'comp-stage6-1';
  const comp2Id = 'comp-stage6-2';
  const comp1Clip = makeClipForRig(comp1Id, 'Comp 1 Bone Clip', comp1Rig);
  const comp2Clip = makeClipForRig(comp2Id, 'Comp 2 Bone Clip', comp2Rig);

  const comp1: ComponentDefinition = {
    id: comp1Id,
    name: 'Rigged Character 1',
    createdAt: base.metadata.createdAt,
    updatedAt: base.metadata.updatedAt,
    document: {
      ...page1.document,
      id: 'doc-comp-1',
      name: 'Rigged Character 1',
      width: 360,
      height: 240,
      nodes: [armRect],
      rigs: [comp1Rig.rig],
    },
    animations: [comp1Clip],
  };

  const comp2: ComponentDefinition = {
    id: comp2Id,
    name: 'Rigged Character 2',
    createdAt: base.metadata.createdAt,
    updatedAt: base.metadata.updatedAt,
    document: {
      ...page1.document,
      id: 'doc-comp-2',
      name: 'Rigged Character 2',
      width: 360,
      height: 240,
      nodes: [armRect],
      rigs: [comp2Rig.rig],
    },
    animations: [comp2Clip],
  };

  const project: FolioProject = {
    ...base,
    pages: [
      {
        ...page1,
        document: {
          ...page1.document,
          nodes: [...page1.document.nodes, armRect],
          rigs: [page1Rig.rig],
        },
      },
      page2,
    ],
    components: [comp1, comp2],
    animations: [page1Clip, page2Clip],
  };

  return {
    project,
    page1Id: page1.id,
    page2Id,
    comp1Id,
    comp2Id,
    page1Rig,
    page2Rig,
    comp1Rig,
    comp2Rig,
    page1Clip,
    page2Clip,
    comp1Clip,
    comp2Clip,
  };
}

describe('Phase 2C.1 — Stabilization & Integrity Program Regression Suite', () => {
  describe('Stage 2 — Data Lifecycle Integrity, Scope Isolation, & Atomic Undo/Redo', () => {
    it('deletes a Page rig and atomically removes only that Page rig boneTracks, preserving other pages/components, with full Undo/Redo', () => {
      const fx = buildMultiScopeFixture();
      expect(validateProject(fx.project).ok).toBe(true);

      const store = createCanonicalEditorStore(createEditorState(fx.project));
      const client = createMainCanvasCommandClient(store);

      const res = client.deleteRig(fx.page1Rig.rig.id, 'Delete Page 1 Rig');
      expect(res.status).toBe('applied');

      const afterDelete = store.getSnapshot().editorState.project;
      expect(validateProject(afterDelete).ok).toBe(true);
      const p1Clip = afterDelete.animations?.find((c) => c.id === fx.page1Clip.id);
      const p2Clip = afterDelete.animations?.find((c) => c.id === fx.page2Clip.id);
      expect(p1Clip?.boneTracks).toBeUndefined();
      // Page 2 and Components remain completely untouched
      expect(p2Clip?.boneTracks?.length).toBe(3);
      expect(afterDelete.components.find((c) => c.id === fx.comp1Id)?.animations?.[0].boneTracks?.length).toBe(3);
      expect(afterDelete.components.find((c) => c.id === fx.comp2Id)?.animations?.[0].boneTracks?.length).toBe(3);

      // Single atomic Undo restores BOTH rig and all 3 boneTracks
      expect(client.undo().status).toBe('applied');
      const afterUndo = store.getSnapshot().editorState.project;
      expect(validateProject(afterUndo).ok).toBe(true);
      expect(afterUndo.pages[0].document.rigs?.length).toBe(1);
      expect(afterUndo.animations?.find((c) => c.id === fx.page1Clip.id)?.boneTracks?.length).toBe(3);

      // Single atomic Redo deletes BOTH rig and boneTracks again
      expect(client.redo().status).toBe('applied');
      const afterRedo = store.getSnapshot().editorState.project;
      expect(validateProject(afterRedo).ok).toBe(true);
      expect(afterRedo.pages[0].document.rigs ?? []).toHaveLength(0);
      expect(afterRedo.animations?.find((c) => c.id === fx.page1Clip.id)?.boneTracks).toBeUndefined();
    });

    it('deletes a single bone, parent subtree (delete-subtree), and reparent-children with exact boneTrack cleanup and Undo/Redo', () => {
      const fx = buildMultiScopeFixture();
      const store = createCanonicalEditorStore(createEditorState(fx.project));
      const client = createMainCanvasCommandClient(store);

      // 1. Delete leaf bone (tip) -> removes ONLY tip track
      const delTip = deleteBoneSafely(fx.page1Rig.rig, fx.page1Rig.tipId, 'delete-subtree');
      expect(delTip.nextRig).not.toBeNull();
      expect(client.updateRig(delTip.nextRig!, 'Delete Tip Bone').status).toBe('applied');
      let p1Clip = store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id);
      expect(p1Clip?.boneTracks?.map((t) => t.boneId).sort()).toEqual(
        [fx.page1Rig.rootId, fx.page1Rig.midId].sort(),
      );
      expect(validateProject(store.getSnapshot().editorState.project).ok).toBe(true);

      // Undo back to 3 bones
      client.undo();
      expect(
        store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id)?.boneTracks?.length,
      ).toBe(3);

      // 2. Delete mid bone with strategy='delete-subtree' -> removes BOTH mid AND tip tracks, preserves root
      const delSubtree = deleteBoneSafely(fx.page1Rig.rig, fx.page1Rig.midId, 'delete-subtree');
      expect(delSubtree.nextRig).not.toBeNull();
      expect(client.updateRig(delSubtree.nextRig!, 'Delete Mid Subtree').status).toBe('applied');
      p1Clip = store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id);
      expect(p1Clip?.boneTracks?.map((t) => t.boneId)).toEqual([fx.page1Rig.rootId]);
      expect(validateProject(store.getSnapshot().editorState.project).ok).toBe(true);

      // Undo restores mid + tip + their tracks atomically
      client.undo();
      expect(
        store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id)?.boneTracks?.length,
      ).toBe(3);

      // 3. Delete mid bone with strategy='reparent-children' -> removes ONLY mid track, preserves root AND tip!
      const delReparent = deleteBoneSafely(fx.page1Rig.rig, fx.page1Rig.midId, 'reparent-children');
      expect(delReparent.nextRig).not.toBeNull();
      expect(client.updateRig(delReparent.nextRig!, 'Delete Mid & Reparent Tip').status).toBe('applied');
      p1Clip = store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id);
      expect(p1Clip?.boneTracks?.map((t) => t.boneId).sort()).toEqual(
        [fx.page1Rig.rootId, fx.page1Rig.tipId].sort(),
      );
      expect(validateProject(store.getSnapshot().editorState.project).ok).toBe(true);
    });

    it('preserves all boneTracks untouched when editing unrelated rig properties (name, bone rename)', () => {
      const fx = buildMultiScopeFixture();
      const store = createCanonicalEditorStore(createEditorState(fx.project));
      const client = createMainCanvasCommandClient(store);
      const beforeClip = store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id);

      const renamedRig = {
        ...updateBoneProperties(fx.page1Rig.rig, fx.page1Rig.rootId, { name: 'Upper Arm Renamed' }),
        name: 'Renamed Arm Rig',
      };
      expect(client.updateRig(renamedRig, 'Rename Rig').status).toBe('applied');

      const afterClip = store.getSnapshot().editorState.project.animations?.find((c) => c.id === fx.page1Clip.id);
      // Reference equality proves unrelated rig edit did not touch or rewrite bone animation clip
      expect(afterClip).toBe(beforeClip);
      expect(afterClip?.boneTracks?.length).toBe(3);
    });

    it('cleans up Component Master boneTracks via sync-component-document without affecting other Components or Pages, with atomic Undo/Redo', () => {
      const fx = buildMultiScopeFixture();
      const store = createCanonicalEditorStore(createEditorState(fx.project));
      const client = createMainCanvasCommandClient(store);
      const comp1 = store.getSnapshot().editorState.project.components.find((c) => c.id === fx.comp1Id)!;

      // Simulate Component Canvas buffer deleting mid subtree from comp1Rig
      const bufferProject = createComponentCanvasBufferProject(comp1, fx.project.designTokens);
      const delSubtree = deleteBoneSafely(fx.comp1Rig.rig, fx.comp1Rig.midId, 'delete-subtree');
      const mutatedCompDoc = {
        ...bufferProject.pages[0].document,
        rigs: [delSubtree.nextRig!],
      };
      // Note: buffer animations still carry all 3 boneTracks before sync cleanup
      const syncAction = createComponentCanvasSyncAction(
        comp1,
        mutatedCompDoc,
        undefined,
        comp1.animations,
      );
      expect(syncAction).not.toBeNull();
      store.dispatchLegacyAction(syncAction!);

      const afterSync = store.getSnapshot().editorState.project;
      expect(validateProject(afterSync).ok).toBe(true);
      const syncedComp1 = afterSync.components.find((c) => c.id === fx.comp1Id)!;
      expect(syncedComp1.animations?.[0].boneTracks?.map((t) => t.boneId)).toEqual([fx.comp1Rig.rootId]);
      // Page 1, Page 2, and Comp 2 completely untouched
      expect(afterSync.animations?.find((c) => c.id === fx.page1Clip.id)?.boneTracks?.length).toBe(3);
      expect(afterSync.components.find((c) => c.id === fx.comp2Id)?.animations?.[0].boneTracks?.length).toBe(3);

      // Atomic Undo restores Component 1 rig and all 3 boneTracks
      expect(client.undo().status).toBe('applied');
      const afterUndo = store.getSnapshot().editorState.project;
      expect(validateProject(afterUndo).ok).toBe(true);
      expect(afterUndo.components.find((c) => c.id === fx.comp1Id)?.animations?.[0].boneTracks?.length).toBe(3);

      // Atomic Redo re-applies both rig update and boneTrack cleanup
      expect(client.redo().status).toBe('applied');
      expect(
        store.getSnapshot().editorState.project.components.find((c) => c.id === fx.comp1Id)?.animations?.[0].boneTracks
          ?.length,
      ).toBe(1);
    });

    it('enforces pageId scope isolation when cleaning page rig tracks even if two pages somehow share a rigId', () => {
      const fx = buildMultiScopeFixture();
      const sharedRigId = fx.page1Rig.rig.id;
      const clonedClipOnPage2: AnimationClip = {
        ...fx.page1Clip,
        id: 'clip-shared-rig-page2',
        pageId: fx.page2Id,
      };
      const cleaned = cleanupBoneTracksForDeletedRig([fx.page1Clip, clonedClipOnPage2], sharedRigId, {
        pageId: fx.page1Id,
      });
      expect(cleaned).not.toBeNull();
      expect(cleaned![0].boneTracks).toBeUndefined();
      // Page 2 clip is strictly preserved because pageId did not match
      expect(cleaned![1]).toBe(clonedClipOnPage2);

      const updatedRigWithoutTip = deleteBoneSafely(fx.page1Rig.rig, fx.page1Rig.tipId, 'delete-subtree').nextRig!;
      const cleanedUpdate = cleanupBoneTracksForUpdatedRig(
        [fx.page1Clip, clonedClipOnPage2],
        updatedRigWithoutTip,
        { pageId: fx.page1Id },
      );
      expect(cleanedUpdate![0].boneTracks?.length).toBe(2);
      expect(cleanedUpdate![1]).toBe(clonedClipOnPage2);
    });
  });

  describe('Stage 3 — Unified Keyframe Timestamp Normalization & Collision Rules', () => {
    it('enforces 1ms integer timestamp precision across normalize, upsert, move, update, and paste', () => {
      expect(BONE_KEYFRAME_TIME_PRECISION_MS).toBe(1);
      expect(normalizeBoneKeyframeTimeMs(123.6, 1000)).toBe(124);
      expect(normalizeBoneKeyframeTimeMs(123.4, 1000)).toBe(123);
      expect(normalizeBoneKeyframeTimeMs(-50, 1000)).toBe(0);
      expect(normalizeBoneKeyframeTimeMs(1500, 1000)).toBe(1000);
      expect(normalizeBoneKeyframeTimeMs(Number.NaN, 1000)).toBe(0);

      let clip = createAnimationClip({ pageId: 'page-1', name: 'Precision Clip', durationMs: 1000 });
      const k1 = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 100.4, { rotationDeg: 10 });
      clip = k1.clip;
      // Upsert at 100.2 rounds to 100 -> overwrites k1 in-place and preserves k1.keyframeId
      const k1Overwrite = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 100.2, { rotationDeg: 25 });
      clip = k1Overwrite.clip;
      expect(k1Overwrite.keyframeId).toBe(k1.keyframeId);
      expect(clip.boneTracks![0].keyframes).toHaveLength(1);
      expect(clip.boneTracks![0].keyframes[0].timeMs).toBe(100);
      expect(clip.boneTracks![0].keyframes[0].pose.rotationDeg).toBe(25);
    });

    it('resolves move/update timestamp collisions so the moved keyframe wins and preserves its ID', () => {
      let clip = createAnimationClip({ pageId: 'page-1', name: 'Move Collision', durationMs: 1000 });
      const kfA = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 200, { rotationDeg: 15 }, 'linear', {
        keyframeId: 'bkf-A',
      });
      clip = kfA.clip;
      const kfB = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 600, { rotationDeg: 75 }, 'ease-out', {
        keyframeId: 'bkf-B',
      });
      clip = kfB.clip;

      // Move kfA onto kfB's timestamp (600ms) -> kfA wins & keeps id 'bkf-A'
      const moved = moveBoneKeyframeInClip(clip, kfA.trackId, 'bkf-A', 600.2);
      const trackAfterMove = moved.boneTracks![0];
      expect(trackAfterMove.keyframes).toHaveLength(1);
      expect(trackAfterMove.keyframes[0].id).toBe('bkf-A');
      expect(trackAfterMove.keyframes[0].timeMs).toBe(600);
      expect(trackAfterMove.keyframes[0].pose.rotationDeg).toBe(15);

      // Update kfB's timeMs onto kfA's timestamp (200ms) -> kfB wins & keeps id 'bkf-B'
      const updated = updateBoneKeyframeInClip(clip, kfA.trackId, 'bkf-B', { timeMs: 200, easing: 'ease-in' });
      const trackAfterUpdate = updated.boneTracks![0];
      expect(trackAfterUpdate.keyframes).toHaveLength(1);
      expect(trackAfterUpdate.keyframes[0].id).toBe('bkf-B');
      expect(trackAfterUpdate.keyframes[0].timeMs).toBe(200);
      expect(trackAfterUpdate.keyframes[0].pose.rotationDeg).toBe(75);
      expect(trackAfterUpdate.keyframes[0].easing).toBe('ease-in');
    });

    it('resolves paste collisions deterministically with pasted keyframes winning and unique integer timestamps', () => {
      let clip = createAnimationClip({ pageId: 'page-1', name: 'Paste Collision', durationMs: 1000 });
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 0, { rotationDeg: 5 }, 'linear', {
        keyframeId: 'bkf-orig-0',
      }).clip;
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 400, { rotationDeg: 20 }, 'linear', {
        keyframeId: 'bkf-orig-400',
      }).clip;

      const pasted = pasteBoneKeyframesInClip(
        clip,
        'rig-1',
        'bone-1',
        [
          { id: 'src-1', timeMs: 0, pose: { rotationDeg: 50 }, easing: 'ease-in' },
          { id: 'src-2', timeMs: 250.4, pose: { rotationDeg: 90 }, easing: 'ease-out' },
        ],
        400,
      );
      const kfs = pasted.clip.boneTracks![0].keyframes;
      expect(kfs.map((k) => k.timeMs)).toEqual([0, 400, 650]);
      // 400ms overwritten by pasted keyframe (rotationDeg 50)
      expect(kfs[1].pose.rotationDeg).toBe(50);
      expect(kfs[1].id).toBe(pasted.pastedKeyframeIds[0]);
      expect(kfs[2].pose.rotationDeg).toBe(90);
      expect(kfs[2].id).toBe(pasted.pastedKeyframeIds[1]);
    });

    it('resolves duration shrink collisions so the keyframe with the latest original timestamp wins and keeps its ID', () => {
      let clip = createAnimationClip({ pageId: 'page-1', name: 'Shrink Clip', durationMs: 1200 });
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 0, { rotationDeg: 0 }, 'linear', {
        keyframeId: 'bkf-0',
      }).clip;
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 600, { rotationDeg: 30 }, 'linear', {
        keyframeId: 'bkf-600',
      }).clip;
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 900, { rotationDeg: 60 }, 'linear', {
        keyframeId: 'bkf-900',
      }).clip;
      clip = upsertBoneKeyframeInClip(clip, 'rig-1', 'bone-1', 1150, { rotationDeg: 95 }, 'ease-out', {
        keyframeId: 'bkf-1150',
      }).clip;

      // Shrink duration from 1200 -> 500ms: 600, 900, 1150 all clamp to 500ms -> 1150ms wins & retains id 'bkf-1150'
      const shrunk = updateClipSettings(clip, { durationMs: 500 });
      const kfs = shrunk.boneTracks![0].keyframes;
      expect(kfs).toHaveLength(2);
      expect(kfs[0]).toMatchObject({ id: 'bkf-0', timeMs: 0, pose: { rotationDeg: 0 } });
      expect(kfs[1]).toMatchObject({ id: 'bkf-1150', timeMs: 500, pose: { rotationDeg: 95 }, easing: 'ease-out' });

      // Direct clampBoneTracksToDuration produces identical deterministic output regardless of input order
      const reversedInput = [{ ...clip.boneTracks![0], keyframes: [...clip.boneTracks![0].keyframes].reverse() }];
      const directClamped = clampBoneTracksToDuration(reversedInput, 500);
      expect(directClamped![0].keyframes).toEqual(kfs);
    });

    it('normalizes unsorted duplicate keyframes deterministically regardless of ordering', () => {
      const unsorted: BoneAnimationKeyframe[] = [
        { id: 'kf-c', timeMs: 500, pose: { rotationDeg: 40 }, easing: 'linear' },
        { id: 'kf-a', timeMs: 100.3, pose: { rotationDeg: 10 }, easing: 'linear' },
        { id: 'kf-b', timeMs: 100.1, pose: { rotationDeg: 20 }, easing: 'ease-in' },
      ];
      const normalized = normalizeBoneTrackKeyframes(unsorted, {
        durationMs: 800,
        collisionPolicy: 'prefer-last',
      });
      expect(normalized.map((k) => k.timeMs)).toEqual([100, 500]);
      expect(normalized[0].id).toBe('kf-b');
      expect(normalized[0].pose.rotationDeg).toBe(20);
    });
  });

  describe('Stage 4 — Strict Referential Validation & Legacy Project Recovery', () => {
    it('rejects missing rig, missing bone, cross-scope Page/Component mismatch, duplicate timestamps, fractional timestamps, and invalid pose fields', () => {
      const fx = buildMultiScopeFixture();
      expect(validateProject(fx.project).ok).toBe(true);

      // 1. Missing rigId on Page clip
      const missingRigProject: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) =>
          clip.id === fx.page1Clip.id
            ? {
                ...clip,
                boneTracks: [{ ...clip.boneTracks![0], rigId: 'rig-nonexistent' }],
              }
            : clip,
        ),
      };
      const resMissingRig = validateProject(missingRigProject);
      expect(resMissingRig.ok).toBe(false);
      if (!resMissingRig.ok) expect(resMissingRig.error).toMatch(/missing or out-of-scope rig/i);

      // 2. Cross-scope mismatch: Page 1 clip references Component 1 rigId!
      const crossScopePageToComp: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) =>
          clip.id === fx.page1Clip.id
            ? {
                ...clip,
                boneTracks: [
                  {
                    ...clip.boneTracks![0],
                    rigId: fx.comp1Rig.rig.id,
                    boneId: fx.comp1Rig.rootId,
                  },
                ],
              }
            : clip,
        ),
      };
      const resCrossPageComp = validateProject(crossScopePageToComp);
      expect(resCrossPageComp.ok).toBe(false);
      if (!resCrossPageComp.ok) expect(resCrossPageComp.error).toMatch(/out-of-scope rig/i);

      // 3. Cross-scope mismatch: Component 1 clip references Page 1 rigId!
      const crossScopeCompToPage: FolioProject = {
        ...fx.project,
        components: fx.project.components.map((comp) =>
          comp.id === fx.comp1Id
            ? {
                ...comp,
                animations: [
                  {
                    ...comp.animations![0],
                    boneTracks: [
                      {
                        ...comp.animations![0].boneTracks![0],
                        rigId: fx.page1Rig.rig.id,
                        boneId: fx.page1Rig.rootId,
                      },
                    ],
                  },
                ],
              }
            : comp,
        ),
      };
      const resCrossCompPage = validateProject(crossScopeCompToPage);
      expect(resCrossCompPage.ok).toBe(false);
      if (!resCrossCompPage.ok) expect(resCrossCompPage.error).toMatch(/out-of-scope rig/i);

      // 4. Missing boneId inside valid rig
      const missingBoneProject: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) =>
          clip.id === fx.page1Clip.id
            ? {
                ...clip,
                boneTracks: [{ ...clip.boneTracks![0], boneId: 'bone-deleted-ghost' }],
              }
            : clip,
        ),
      };
      const resMissingBone = validateProject(missingBoneProject);
      expect(resMissingBone.ok).toBe(false);
      if (!resMissingBone.ok) expect(resMissingBone.error).toMatch(/missing bone/i);

      // 5. Duplicate timestamps inside a BoneAnimationTrack
      const dupTimeProject: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) =>
          clip.id === fx.page1Clip.id
            ? {
                ...clip,
                boneTracks: [
                  {
                    ...clip.boneTracks![0],
                    keyframes: [
                      { id: 'kf-dup-1', timeMs: 300, pose: { rotationDeg: 10 }, easing: 'linear' },
                      { id: 'kf-dup-2', timeMs: 300, pose: { rotationDeg: 40 }, easing: 'linear' },
                    ],
                  },
                ],
              }
            : clip,
        ),
      };
      expect(validateProject(dupTimeProject).ok).toBe(false);

      // 6. Unnormalized fractional timestamp
      const fractionalTimeProject: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) =>
          clip.id === fx.page1Clip.id
            ? {
                ...clip,
                boneTracks: [
                  {
                    ...clip.boneTracks![0],
                    keyframes: [{ id: 'kf-frac', timeMs: 123.5, pose: { rotationDeg: 10 }, easing: 'linear' }],
                  },
                ],
              }
            : clip,
        ),
      };
      expect(validateProject(fractionalTimeProject).ok).toBe(false);

      // 7. Invalid unknown pose field / NaN pose value
      const badPoseProject = JSON.parse(JSON.stringify(fx.project)) as FolioProject;
      (badPoseProject.animations![0].boneTracks![0].keyframes[0].pose as Record<string, unknown>).bogusField = 123;
      expect(validateProject(badPoseProject).ok).toBe(false);
    });

    it('deterministically recovers legacy projects (rigTracks -> boneTracks, dangling tracks, duplicate/fractional/out-of-range timestamps, invalid pose fields) while preserving all valid data', () => {
      const fx = buildMultiScopeFixture();
      const rawLegacy = JSON.parse(JSON.stringify(fx.project)) as Record<string, unknown>;

      // Corrupt Page 1 clip with legacy `rigTracks`, dangling bone, cross-scope rig, duplicate & out-of-range timestamps, and bad pose fields
      const rawAnimations = rawLegacy.animations as Array<Record<string, unknown>>;
      const rawP1Clip = rawAnimations[0];
      rawP1Clip.rigTracks = [
        {
          id: 'legacy-track-root',
          rigId: fx.page1Rig.rig.id,
          boneId: fx.page1Rig.rootId,
          keyframes: [
            { id: 'lkf-early', timeMs: 150.4, pose: { rotationDeg: 12, badField: 'oops', stretch: -5 }, easing: 'linear' },
            { id: 'lkf-collide', timeMs: 150.2, pose: { rotationDeg: 22 }, easing: 'ease-in' },
            { id: 'lkf-over-1', timeMs: 1400, pose: { rotationDeg: 50 }, easing: 'linear' },
            { id: 'lkf-over-2', timeMs: 1800, pose: { rotationDeg: 85 }, easing: 'ease-out' },
          ],
        },
        {
          id: 'legacy-track-dangling-bone',
          rigId: fx.page1Rig.rig.id,
          boneId: 'bone-no-longer-exists',
          keyframes: [{ id: 'lkf-ghost', timeMs: 0, pose: { rotationDeg: 10 }, easing: 'linear' }],
        },
        {
          id: 'legacy-track-cross-scope',
          rigId: fx.comp1Rig.rig.id,
          boneId: fx.comp1Rig.rootId,
          keyframes: [{ id: 'lkf-cross', timeMs: 0, pose: { rotationDeg: 10 }, easing: 'linear' }],
        },
      ];
      delete rawP1Clip.boneTracks;

      // Also verify legacy recovery on Component 1 animations
      const rawComponents = rawLegacy.components as Array<Record<string, unknown>>;
      const rawComp1Clip = (rawComponents[0].animations as Array<Record<string, unknown>>)[0];
      rawComp1Clip.rigTracks = [
        {
          id: 'legacy-comp-root',
          rigId: fx.comp1Rig.rig.id,
          boneId: fx.comp1Rig.rootId,
          keyframes: [
            { id: 'ckf-1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
            { id: 'ckf-2', timeMs: 500.6, pose: { rotationDeg: 45 }, easing: 'ease-in-out' },
          ],
        },
      ];
      delete rawComp1Clip.boneTracks;

      const recovered = migrateProjectToV2(rawLegacy);
      expect(validateProject(recovered).ok).toBe(true);

      const p1RecoveredClip = recovered.animations!.find((c) => c.id === fx.page1Clip.id)!;
      expect('rigTracks' in (p1RecoveredClip as unknown as Record<string, unknown>)).toBe(false);
      // Only valid root track survived; dangling bone & cross-scope tracks pruned cleanly
      expect(p1RecoveredClip.boneTracks).toHaveLength(1);
      expect(p1RecoveredClip.boneTracks![0].id).toBe('legacy-track-root');
      const kfs = p1RecoveredClip.boneTracks![0].keyframes;
      // 150.4 & 150.2 collided at 150 (150.4 had later original timestamp so lkf-early wins!)
      // 1400 & 1800 clamped to 1200 (1800 had latest original timestamp so lkf-over-2 wins!)
      expect(kfs.map((k) => k.timeMs)).toEqual([150, 1200]);
      expect(kfs[0].id).toBe('lkf-early');
      expect(kfs[0].pose).toEqual({ rotationDeg: 12 });
      expect(kfs[1].id).toBe('lkf-over-2');
      expect(kfs[1].pose).toEqual({ rotationDeg: 85 });

      const comp1RecoveredClip = recovered.components.find((c) => c.id === fx.comp1Id)!.animations![0];
      expect(comp1RecoveredClip.boneTracks).toHaveLength(1);
      expect(comp1RecoveredClip.boneTracks![0].keyframes.map((k) => k.timeMs)).toEqual([0, 501]);

      // Idempotence: running recovery a second time reports mutated=false
      const secondPass = recoverLegacyBoneTracksOnRawClips(
        recovered.animations!,
        (clip) => recovered.pages.find((p) => p.id === clip.pageId)?.document.rigs,
      );
      expect(secondPass.mutated).toBe(false);
    });
  });

  describe('Stage 5 & 6 — Persistence Formats (.flop JSON & ZIP) & Runtime/Export Parity', () => {
    it('round-trips Page & Component boneTracks cleanly through .flop JSON and .flop ZIP archives', async () => {
      const fx = buildMultiScopeFixture();
      const json = serializeProjectToFlopJson(fx.project);
      const fromJson = migrateProjectToV2(parseProjectJsonSafe(json));
      expect(validateProject(fromJson).ok).toBe(true);
      expect(fromJson.animations?.[0].boneTracks).toEqual(fx.page1Clip.boneTracks);
      expect(fromJson.components[0].animations?.[0].boneTracks).toEqual(fx.comp1Clip.boneTracks);

      const zipBytes = await serializeProjectToFlopZip(fx.project);
      const fromZip = await parseFlopZipArchive(zipBytes);
      expect(validateProject(fromZip).ok).toBe(true);
      expect(fromZip.animations?.[0].boneTracks).toEqual(fx.page1Clip.boneTracks);
      expect(fromZip.components[0].animations?.[0].boneTracks).toEqual(fx.comp1Clip.boneTracks);
    });

    it('honors autoplayOnly, clipIds, effectiveLoop, and export helpers for boneTracks across Page and Component Instance runtimes', () => {
      const fx = buildMultiScopeFixture();
      const nonAutoplayClip: AnimationClip = {
        ...fx.page1Clip,
        id: 'clip-manual-only',
        autoplay: false,
      };

      // autoplayOnly skips non-autoplay bone clips
      const skipped = evaluateClipBonePosesAtTime(nonAutoplayClip, 300, { autoplayOnly: true });
      expect(Object.keys(skipped)).toHaveLength(0);

      const docEvalSkipped = evaluateDocumentWithRigsAtTime(
        fx.project.pages[0].document,
        [nonAutoplayClip],
        300,
        {},
        { autoplayOnly: true },
      );
      expect(
        docEvalSkipped.rigs.resultsByRigId[fx.page1Rig.rig.id].bonesById[fx.page1Rig.rootId].clampedLocalPose
          .rotationDeg,
      ).toBeCloseTo(0, 4);

      // Component Instance evaluation honors explicit clipIds and effectiveLoop for boneTracks
      const comp1 = fx.project.components.find((c) => c.id === fx.comp1Id)!;
      const altCompClip = upsertBoneKeyframeInClip(
        upsertBoneKeyframeInClip(
          createAnimationClip({
            pageId: fx.comp1Id,
            name: 'Alt Non-Autoplay Bone Clip',
            durationMs: 1000,
            autoplay: false,
            loop: false,
          }),
          fx.comp1Rig.rig.id,
          fx.comp1Rig.rootId,
          0,
          { rotationDeg: 0 },
          'linear',
        ).clip,
        fx.comp1Rig.rig.id,
        fx.comp1Rig.rootId,
        1000,
        { rotationDeg: 80 },
        'linear',
      ).clip;
      const compWithTwoClips: ComponentDefinition = {
        ...comp1,
        animations: [comp1.animations![0], altCompClip],
      };

      // Explicitly select only altCompClip via clipIds -> evaluates 40deg at 500ms, clamped to 80deg at 1500ms (loop=false)
      const evalAt500 = evaluateComponentInstanceWithRigsAtTime(
        compWithTwoClips,
        'inst-1',
        500,
        {},
        { clipIds: new Set([altCompClip.id]) },
      );
      expect(
        evalAt500.rigs.resultsByRigId[fx.comp1Rig.rig.id].bonesById[fx.comp1Rig.rootId].clampedLocalPose.rotationDeg,
      ).toBeCloseTo(40, 2);

      const evalAt1500 = evaluateComponentInstanceWithRigsAtTime(
        compWithTwoClips,
        'inst-1',
        1500,
        {},
        { clipIds: new Set([altCompClip.id]) },
      );
      expect(
        evalAt1500.rigs.resultsByRigId[fx.comp1Rig.rig.id].bonesById[fx.comp1Rig.rootId].clampedLocalPose.rotationDeg,
      ).toBeCloseTo(80, 2);

      // Export helpers recognize bone-only clips as playable & compute effective duration
      const activeExportClips = resolveActiveExportPageClips(fx.project, fx.project.pages[0], fx.page1Clip);
      expect(activeExportClips.map((c) => c.id)).toContain(fx.page1Clip.id);
      const effectiveDuration = getEffectivePageAnimationDurationMs(fx.project, fx.project.pages[0], fx.page1Clip);
      expect(effectiveDuration).toBe(1200);

      // Record snapshot creates valid normalized integer timestamps
      const snapClip = recordRigPoseSnapshotInClip(
        createAnimationClip({ pageId: fx.page1Id, name: 'Snap', durationMs: 1000 }),
        fx.page1Rig.rig,
        333.7,
        { [fx.page1Rig.rig.id]: { [fx.page1Rig.rootId]: { rotationDeg: 22 } } },
      );
      expect(snapClip.boneTracks?.every((t) => t.keyframes[0].timeMs === 334)).toBe(true);
    });
  });

  describe('Stage 6 — Repair Round 2: Precision Alignment, Collision-Safe Keys, Diagnostics & Runtime Regressions', () => {
    it('aligns clip durationMs and bone keyframe timeMs to a single integer-ms precision rule across creation, updates, validation, and migration', () => {
      // 1. Canonical duration normalization
      expect(normalizeClipDurationMs(999.6)).toBe(1000);
      expect(normalizeClipDurationMs(1200.4)).toBe(1200);
      expect(normalizeClipDurationMs(25)).toBe(100);
      expect(normalizeClipDurationMs(90_000)).toBe(60_000);

      // 2. normalizeBoneKeyframeTimeMs never exceeds raw fractional durationMs
      expect(normalizeBoneKeyframeTimeMs(999.6, 999.6)).toBe(999);
      expect(normalizeBoneKeyframeTimeMs(999.6, 1000)).toBe(1000);

      // 3. createAnimationClip & updateClipSettings enforce integer durationMs
      const created = createAnimationClip({ pageId: 'page-1', name: 'Fractional', durationMs: 999.6 });
      expect(created.durationMs).toBe(1000);
      const updated = updateClipSettings(created, { durationMs: 1499.4 });
      expect(updated.durationMs).toBe(1499);

      // 4. validateProject rejects fractional clip durationMs
      const fx = buildMultiScopeFixture();
      const fractionalProject: FolioProject = {
        ...fx.project,
        animations: fx.project.animations!.map((clip) => ({
          ...clip,
          durationMs: 999.6,
        })),
      };
      const val = validateProject(fractionalProject);
      expect(val.ok).toBe(false);
      if (!val.ok) expect(val.error).toMatch(/clip timing/i);

      // 5. migrateProjectToV2WithReport normalizes fractional durationMs & clamps keyframes cleanly without losing valid tracks
      const migrated = migrateProjectToV2WithReport(fractionalProject, { recordDiagnostics: false });
      expect(migrated.mutated).toBe(true);
      expect(migrated.project.animations?.[0].durationMs).toBe(1000);
      expect(migrated.project.animations?.[0].boneTracks?.length).toBe(fx.page1Clip.boneTracks?.length);
      expect(
        migrated.boneAnimationRecovery.entries.some((entry) => entry.reason === 'duration-normalized'),
      ).toBe(true);
      expect(validateProject(migrated.project).ok).toBe(true);
    });

    it('keeps (rigId, boneId) pairs strictly collision-free when IDs contain colons (a:b + c vs a + b:c)', () => {
      const fx = buildMultiScopeFixture();
      const baseRigA = createThreeBoneChainRig('Rig Colon A').rig;
      const baseRigB = createThreeBoneChainRig('Rig Colon B').rig;
      const rigAB: RigDefinition = {
        ...baseRigA,
        id: 'a:b',
        rootBoneId: 'c',
        bones: [{ ...baseRigA.bones[0], id: 'c', parentBoneId: null }],
        bindings: [],
      };
      const rigA: RigDefinition = {
        ...baseRigB,
        id: 'a',
        rootBoneId: 'b:c',
        bones: [{ ...baseRigB.bones[0], id: 'b:c', parentBoneId: null }],
        bindings: [],
      };

      let clip = createAnimationClip({ pageId: fx.page1Id, name: 'Colon Safe', durationMs: 1000 });
      clip = upsertBoneKeyframeInClip(clip, 'a:b', 'c', 0, { rotationDeg: 10 }, 'linear').clip;
      clip = upsertBoneKeyframeInClip(clip, 'a:b', 'c', 1000, { rotationDeg: 50 }, 'linear').clip;
      clip = upsertBoneKeyframeInClip(clip, 'a', 'b:c', 0, { rotationDeg: -20 }, 'linear').clip;
      clip = upsertBoneKeyframeInClip(clip, 'a', 'b:c', 1000, { rotationDeg: -60 }, 'linear').clip;

      const collisionProject: FolioProject = {
        ...fx.project,
        pages: fx.project.pages.map((p, idx) =>
          idx === 0
            ? {
                ...p,
                document: {
                  ...p.document,
                  rigs: [rigAB, rigA],
                },
              }
            : p,
        ),
        animations: [clip],
      };

      // Validation must NOT falsely flag ("a:b", "c") and ("a", "b:c") as duplicates
      expect(validateProject(collisionProject).ok).toBe(true);

      // Recovery must preserve BOTH tracks without merging them into one bucket
      const recovered = recoverLegacyBoneTracksOnRawClips(
        collisionProject.animations,
        () => [rigAB, rigA],
        {
          scope: 'page',
          resolveOwnerId: () => fx.page1Id,
        },
      );
      expect(recovered.preservedValidTrackCount).toBe(2);
      expect(recovered.discardedTrackCount).toBe(0);
      expect((recovered.clips as AnimationClip[])[0].boneTracks).toHaveLength(2);

      // Evaluator must resolve distinct poses for both rigs at 500ms
      const poses = evaluateClipBonePosesAtTime(clip, 500);
      expect(poses['a:b']?.['c']?.rotationDeg).toBeCloseTo(30, 3);
      expect(poses['a']?.['b:c']?.rotationDeg).toBeCloseTo(-40, 3);
    });

    it('surfaces explicit recovery reasons and preserved counts in Folio existing Diagnostics (studioProfiler)', () => {
      const fx = buildMultiScopeFixture();
      const projId = fx.project.metadata.id;
      clearProjectRecoveryReport(projId);

      const rawDirty = structuredClone(fx.project) as unknown as Record<string, unknown>;
      const rawAnims = rawDirty.animations as Array<Record<string, unknown>>;
      const pageClip = rawAnims[0];
      const existingTracks = pageClip.boneTracks as Array<Record<string, unknown>>;
      pageClip.boneTracks = [
        ...existingTracks,
        {
          id: 'bt-orphan-rig',
          rigId: 'rig-does-not-exist',
          boneId: 'bone-x',
          keyframes: [{ id: 'kf-x', timeMs: 0, pose: { rotationDeg: 15 }, easing: 'linear' }],
        },
        {
          id: 'bt-orphan-bone',
          rigId: fx.page1Rig.rig.id,
          boneId: 'bone-deleted',
          keyframes: [{ id: 'kf-y', timeMs: 0, pose: { rotationDeg: 25 }, easing: 'linear' }],
        },
      ];

      const migration = migrateProjectToV2WithReport(rawDirty);
      expect(migration.mutated).toBe(true);
      expect(migration.boneAnimationRecovery.discardedTrackCount).toBe(2);
      expect(migration.boneAnimationRecovery.preservedValidTrackCount).toBeGreaterThanOrEqual(2);
      expect(migration.boneAnimationRecovery.entries.map((e) => e.reason)).toEqual(
        expect.arrayContaining(['missing-or-out-of-scope-rig', 'missing-bone']),
      );
      expect(getProjectRecoveryReport(projId)?.discardedTrackCount).toBe(2);

      // Existing Studio Profiler surfaces recovery diagnostics directly in ProjectHealthSnapshot & checks
      const health = analyzeProjectHealth(migration.project);
      expect(health.boneAnimationRecovery?.discardedTrackCount).toBe(2);
      const recoveryCheck = health.checks.find((c) => c.id === 'bone-animation-recovery');
      expect(recoveryCheck).toBeDefined();
      expect(recoveryCheck?.status).toBe('warning');
      expect(recoveryCheck?.summary).toContain('Discarded 2 invalid bone track(s)');
      expect(recoveryCheck?.summary).toContain('missing-or-out-of-scope-rig');
      expect(recoveryCheck?.summary).toContain('missing-bone');

      clearProjectRecoveryReport(projId);
    });

    it('detects bone-only clips in standalone SVG export helper and checks squashStrength in hasNonRestPose', () => {
      const fx = buildMultiScopeFixture();
      // page1Clip has boneTracks and 0 node tracks -> documentHasAnyAnimations must return true
      expect(fx.page1Clip.tracks).toHaveLength(0);
      expect((fx.page1Clip.boneTracks ?? []).length).toBeGreaterThan(0);
      expect(
        documentHasAnyAnimations(
          fx.project.pages[0].document.nodes,
          fx.project.components,
          fx.page1Clip,
        ),
      ).toBe(true);

      // hasNonRestPose recognizes non-default squashStrength (default = 1)
      expect(hasNonRestPose({ 'rig-1': { 'bone-1': { squashStrength: 1 } } })).toBe(false);
      expect(hasNonRestPose({ 'rig-1': { 'bone-1': { squashStrength: 1.6 } } })).toBe(true);
    });
  });
});
