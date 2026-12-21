import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ]),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import {
  createComponentCanvasBufferProject,
  createComponentCanvasSyncAction,
  createComponentCanvasSyncSession,
} from '../src/app/componentCanvasSync';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { BoneAnimationTimeline } from '../src/app/workspace/BoneAnimationTimeline';
import { evaluateWorkspacePlaybackDocumentWithRigs } from '../src/app/workspace/useMotionPlayback';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  AnimationClip,
  ComponentDefinition,
  RectNode,
  RigDefinition,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import {
  clipHasBoneKeyframes,
  createAnimationClip,
  deleteBoneKeyframeFromClip,
  evaluateClipBonePosesAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
  interpolateBonePose,
  mergeDocumentRigPoses,
  moveBoneKeyframeInClip,
  recordRigPoseSnapshotInClip,
  updateBoneKeyframeInClip,
  updateClipSettings,
  upsertBoneKeyframeInClip,
} from '../src/engines/animation';
import { addBoneToHierarchy, bindNodeToBone, createRigFromDrag } from '../src/engines/rig';

function flattenVNodes(node: unknown): VNode<Record<string, unknown>>[] {
  const result: VNode<Record<string, unknown>>[] = [];
  const walk = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) {
      item.forEach(walk);
      return;
    }
    const vnode = item as VNode<Record<string, unknown>>;
    if ('type' in vnode) {
      result.push(vnode);
      const children = vnode.props?.children;
      if (children !== undefined) walk(children);
    }
  };
  walk(node);
  return result;
}

function findByTestId(node: unknown, testId: string): VNode<Record<string, unknown>> | undefined {
  return flattenVNodes(node).find((vn) => vn.props?.['data-testid'] === testId);
}

function buildRiggedRectFixture() {
  const project = createInitialProject();
  const page = getActivePage(project);
  const armRect: RectNode = {
    id: 'rect-arm-1',
    type: 'rect',
    name: 'Arm Rect',
    parentId: null,
    x: 200,
    y: 160,
    width: 120,
    height: 28,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#f59e0b', stroke: '#ffffff', strokeWidth: 1 },
  };
  const handRect: RectNode = {
    id: 'rect-hand-1',
    type: 'rect',
    name: 'Hand Rect',
    parentId: null,
    x: 320,
    y: 164,
    width: 48,
    height: 20,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
  };

  const created = createRigFromDrag(
    { x: 200, y: 174 },
    { x: 300, y: 174 },
    { name: 'Arm Rig', rootBoneName: 'Upper Arm' },
  );
  const withChild = addBoneToHierarchy(created.rig, created.rootBoneId, 'child', {
    name: 'Forearm',
    length: 80,
    jointType: 'hinge',
  });
  let rig: RigDefinition = withChild.rig;
  rig = bindNodeToBone(rig, created.rootBoneId, armRect).rig;
  rig = bindNodeToBone(rig, withChild.boneId, handRect).rig;

  const doc = {
    ...page.document,
    nodes: [...page.document.nodes, armRect, handRect],
    rigs: [rig],
  };

  return {
    project: {
      ...project,
      pages: project.pages.map((p) => (p.id === page.id ? { ...p, document: doc } : p)),
    },
    pageId: page.id,
    document: doc,
    rig,
    rootBoneId: created.rootBoneId,
    childBoneId: withChild.boneId,
    armRect,
    handRect,
  };
}

describe('Phase 2C — Bone Animation Timeline Core Engine, Commands, Persistence & UI', () => {
  it('creates, moves, updates, and deletes bone keyframes cleanly without mutating RigBone.restPose', () => {
    const fixture = buildRiggedRectFixture();
    const restBefore = structuredClone(fixture.rig.bones.map((b) => b.restPose));

    let clip = createAnimationClip({
      pageId: fixture.pageId,
      name: 'Wave',
      durationMs: 1200,
      loop: true,
    });

    const kf0 = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 0, { rotationDeg: 0 }, 'linear');
    clip = kf0.clip;
    const kf1 = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 800, { rotationDeg: 60 }, 'linear');
    clip = kf1.clip;

    expect(clipHasBoneKeyframes(clip)).toBe(true);
    expect(clip.boneTracks).toHaveLength(1);
    expect(clip.boneTracks![0].keyframes).toHaveLength(2);
    expect(clip.boneTracks![0].keyframes.map((k) => k.timeMs)).toEqual([0, 800]);

    // Move second keyframe from 800ms -> 600ms
    clip = moveBoneKeyframeInClip(clip, kf1.trackId, kf1.keyframeId, 600);
    expect(clip.boneTracks![0].keyframes.map((k) => k.timeMs)).toEqual([0, 600]);

    // Update easing & pose
    clip = updateBoneKeyframeInClip(clip, kf1.trackId, kf1.keyframeId, {
      easing: 'ease-in-out',
      pose: { rotationDeg: 90 },
    });
    const movedKf = clip.boneTracks![0].keyframes.find((k) => k.id === kf1.keyframeId);
    expect(movedKf?.easing).toBe('ease-in-out');
    expect(movedKf?.pose.rotationDeg).toBe(90);

    // Record multi-bone rig snapshot at 1200ms
    clip = recordRigPoseSnapshotInClip(
      clip,
      fixture.rig,
      1200,
      {
        [fixture.rig.id]: {
          [fixture.rootBoneId]: { rotationDeg: 30 },
          [fixture.childBoneId]: { rotationDeg: -45 },
        },
      },
      { easing: 'ease-out' },
    );
    expect(clip.boneTracks).toHaveLength(2);

    // Delete keyframe and confirm track cleanup when last keyframe is removed
    clip = deleteBoneKeyframeFromClip(clip, kf1.trackId, kf1.keyframeId);
    expect(clip.boneTracks![0].keyframes.map((k) => k.timeMs)).toEqual([0, 1200]);

    const childTrack = clip.boneTracks!.find((t) => t.boneId === fixture.childBoneId)!;
    clip = deleteBoneKeyframeFromClip(clip, childTrack.id, childTrack.keyframes[0].id);
    expect(clip.boneTracks).toHaveLength(1);

    // RigBone.restPose must remain 100% untouched
    expect(fixture.rig.bones.map((b) => b.restPose)).toEqual(restBefore);
  });

  it('interpolates BonePose smoothly with linear and easing curves, clamps endpoints, and animates bound artwork via existing FK without corrupting canonical geometry', () => {
    const fixture = buildRiggedRectFixture();
    const canonicalArmBefore = structuredClone(fixture.armRect);
    const canonicalHandBefore = structuredClone(fixture.handRect);

    expect(
      interpolateBonePose({ rotationDeg: 0, translateX: 0 }, { rotationDeg: 90, translateX: 40 }, 0.5),
    ).toEqual({
      translateX: 20,
      rotationDeg: 45,
    });

    let clip = createAnimationClip({
      pageId: fixture.pageId,
      name: 'Swing',
      durationMs: 1000,
      loop: false,
    });
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 0, { rotationDeg: 0 }, 'linear').clip;
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 1000, { rotationDeg: 90 }, 'linear').clip;
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.childBoneId, 0, { rotationDeg: 0 }, 'linear').clip;
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.childBoneId, 1000, { rotationDeg: 40 }, 'ease-in-out').clip;

    // Midpoint evaluation at 500ms
    const posesAt500 = evaluateClipBonePosesAtTime(clip, 500);
    expect(posesAt500[fixture.rig.id][fixture.rootBoneId].rotationDeg).toBeCloseTo(45, 3);
    expect(posesAt500[fixture.rig.id][fixture.childBoneId].rotationDeg).toBeCloseTo(20, 1);

    // Evaluate full document + FK through unified playback runtime
    const eval0 = evaluateDocumentWithRigsAtTime(fixture.document, [clip], 0);
    const eval500 = evaluateDocumentWithRigsAtTime(fixture.document, [clip], 500);
    const eval1000 = evaluateDocumentWithRigsAtTime(fixture.document, [clip], 1000);

    const arm0 = eval0.document.nodes.find((n) => n.id === fixture.armRect.id)!;
    const arm500 = eval500.document.nodes.find((n) => n.id === fixture.armRect.id)!;
    const arm1000 = eval1000.document.nodes.find((n) => n.id === fixture.armRect.id)!;
    const hand500 = eval500.document.nodes.find((n) => n.id === fixture.handRect.id)!;

    expect(arm0.rotation).toBeCloseTo(0, 3);
    expect(arm500.rotation).toBeCloseTo(45, 2);
    expect(arm1000.rotation).toBeCloseTo(90, 2);
    // Child bone inherits parent FK rotation + its own 20deg local rotation
    expect(hand500.rotation).toBeCloseTo(65, 1);

    // Transient override merges on top of animated clip poses cleanly
    const merged = mergeDocumentRigPoses(posesAt500, {
      [fixture.rig.id]: { [fixture.rootBoneId]: { rotationDeg: 75 } },
    });
    expect(merged[fixture.rig.id][fixture.rootBoneId].rotationDeg).toBe(75);
    expect(merged[fixture.rig.id][fixture.childBoneId].rotationDeg).toBeCloseTo(20, 1);

    // Stop playback (isPlaying=false, previewActive=false) returns exact rest pose
    const stopped = evaluateWorkspacePlaybackDocumentWithRigs({
      document: fixture.document,
      activeClip: clip,
      playheadMs: 500,
      isMotionSurfaceActive: true,
      isPlaying: false,
      previewActive: false,
    });
    const armStopped = stopped.document.nodes.find((n) => n.id === fixture.armRect.id)!;
    expect(armStopped.rotation).toBeCloseTo(0, 3);

    // Canonical base geometry & restPose are completely uncorrupted
    expect(fixture.document.nodes.find((n) => n.id === fixture.armRect.id)).toEqual(canonicalArmBefore);
    expect(fixture.document.nodes.find((n) => n.id === fixture.handRect.id)).toEqual(canonicalHandBefore);
  });

  it('commits bone timeline edits via Native Command Engine with Undo/Redo and duration clamping', () => {
    const fixture = buildRiggedRectFixture();
    const store = createCanonicalEditorStore(createEditorState(fixture.project));
    const client = createMainCanvasCommandClient(store);

    let clip = createAnimationClip({
      pageId: fixture.pageId,
      name: 'Walk',
      durationMs: 1200,
    });
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 0, { rotationDeg: 0 }).clip;
    clip = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 1000, { rotationDeg: 45 }).clip;

    const createRes = client.createAnimationClip(clip, 'Create bone clip');
    expect(createRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations).toHaveLength(1);
    expect(store.getSnapshot().editorState.project.animations![0].boneTracks![0].keyframes).toHaveLength(2);

    // Shrink duration from 1200ms -> 800ms via updateClipSettings -> clamps 1000ms keyframe to 800ms
    const shortened = updateClipSettings(clip, { durationMs: 800 });
    expect(shortened.boneTracks![0].keyframes.map((k) => k.timeMs)).toEqual([0, 800]);
    const updateRes = client.updateAnimationClip(shortened, 'Shorten bone clip');
    expect(updateRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations![0].durationMs).toBe(800);
    expect(store.getSnapshot().editorState.project.animations![0].boneTracks![0].keyframes[1].timeMs).toBe(800);

    // Undo restores 1200ms duration and 1000ms keyframe
    client.undo();
    expect(store.getSnapshot().editorState.project.animations![0].durationMs).toBe(1200);
    expect(store.getSnapshot().editorState.project.animations![0].boneTracks![0].keyframes[1].timeMs).toBe(1000);

    // Undo again removes the created clip
    client.undo();
    expect(store.getSnapshot().editorState.project.animations ?? []).toHaveLength(0);

    // Redo x2 restores the shortened clip
    client.redo();
    client.redo();
    expect(store.getSnapshot().editorState.project.animations![0].durationMs).toBe(800);
    expect(store.getSnapshot().editorState.project.animations![0].boneTracks![0].keyframes[1].timeMs).toBe(800);
  });

  it('isolates Page Rig animations from Component Master Rig animations, evaluates Component Instances independently, and survives .flop v2 JSON & ZIP round-trip', async () => {
    const fixture = buildRiggedRectFixture();

    // Create a Component Master with its own isolated Rig & Bone Animation Clip
    const compRect: RectNode = {
      id: 'comp-arm-1',
      type: 'rect',
      name: 'Component Arm',
      parentId: null,
      x: 40,
      y: 40,
      width: 90,
      height: 22,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#10b981', stroke: '#ffffff', strokeWidth: 1 },
    };
    const compRigCreated = createRigFromDrag(
      { x: 40, y: 51 },
      { x: 120, y: 51 },
      { name: 'Comp Rig', rootBoneName: 'Comp Root' },
    );
    const compRig = bindNodeToBone(compRigCreated.rig, compRigCreated.rootBoneId, compRect).rig;
    let compClip = createAnimationClip({
      pageId: 'comp-page-1',
      name: 'Comp Wave',
      durationMs: 1000,
      loop: true,
      autoplay: true,
    });
    compClip = upsertBoneKeyframeInClip(compClip, compRig.id, compRigCreated.rootBoneId, 0, { rotationDeg: 0 }, 'linear').clip;
    compClip = upsertBoneKeyframeInClip(compClip, compRig.id, compRigCreated.rootBoneId, 1000, { rotationDeg: -60 }, 'linear').clip;

    const component: ComponentDefinition = {
      id: 'comp-animated-rig',
      name: 'Animated Character',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
      document: {
        id: 'comp-doc-1',
        name: 'Animated Character',
        width: 240,
        height: 180,
        background: '#111827',
        nodes: [compRect],
        rigs: [compRig],
      },
      animations: [compClip],
    };

    // Component instance evaluation at 500ms animates component bone to -30deg
    const evalInst500 = evaluateComponentInstanceWithRigsAtTime(component, 'inst-1', 500);
    const instArm500 = evalInst500.document.nodes.find((n) => n.id === compRect.id)!;
    expect(instArm500.rotation).toBeCloseTo(-30, 2);

    // Component Canvas buffer deep-clones boneTracks and syncs back cleanly when edited
    const bufferProject = createComponentCanvasBufferProject(component);
    expect(bufferProject.animations?.[0].boneTracks).toEqual(compClip.boneTracks);
    expect(bufferProject.animations?.[0].boneTracks).not.toBe(compClip.boneTracks);

    const editedCompClip = upsertBoneKeyframeInClip(
      bufferProject.animations![0],
      compRig.id,
      compRigCreated.rootBoneId,
      500,
      { rotationDeg: -20 },
      'ease-out',
    ).clip;
    const session = createComponentCanvasSyncSession(component);
    const syncedAction = createComponentCanvasSyncAction(
      component,
      bufferProject.pages[0].document,
      session,
      [editedCompClip],
    );
    expect(syncedAction?.animations?.[0].boneTracks).toEqual(editedCompClip.boneTracks);

    // Page clip is strictly scoped to Page Rig
    let pageClip: AnimationClip = createAnimationClip({
      pageId: fixture.pageId,
      name: 'Page Wave',
      durationMs: 1200,
    });
    pageClip = upsertBoneKeyframeInClip(pageClip, fixture.rig.id, fixture.rootBoneId, 0, { rotationDeg: 0 }).clip;
    pageClip = upsertBoneKeyframeInClip(pageClip, fixture.rig.id, fixture.rootBoneId, 600, { rotationDeg: 45 }).clip;

    const fullProject = {
      ...fixture.project,
      components: [component],
      animations: [pageClip],
    };
    const validation = validateProject(fullProject);
    expect(validation.ok).toBe(true);

    // .flop v2 JSON round-trip
    const serializedJson = serializeProjectToFlopJson(fullProject);
    const parsedRaw = parseProjectJsonSafe(serializedJson);
    const parsedValidation = validateProject(parsedRaw);
    expect(parsedValidation.ok).toBe(true);
    const parsedProject = parsedRaw as typeof fullProject;
    expect(parsedProject.animations?.[0].boneTracks).toEqual(pageClip.boneTracks);
    expect(parsedProject.components[0].animations?.[0].boneTracks).toEqual(compClip.boneTracks);

    // .flop v2 ZIP archive round-trip
    const zipBytes = await serializeProjectToFlopZip(fullProject);
    const parsedZip = await parseFlopZipArchive(zipBytes);
    expect(parsedZip.animations?.[0].boneTracks).toEqual(pageClip.boneTracks);
    expect(parsedZip.components[0].animations?.[0].boneTracks).toEqual(compClip.boneTracks);
  });

  it('renders BoneAnimationTimeline empty state without a rig and full track/keyframe controls when a rig exists', () => {
    const onCreateNewRig = vi.fn();
    const emptyTree = BoneAnimationTimeline({
      workspaceScope: 'main',
      rigs: [],
      selectedRigId: null,
      selectedBoneId: null,
      pageClips: [],
      activeClip: null,
      playheadMs: 0,
      isPlaying: false,
      previewActive: false,
      onSelectRigAndBone: vi.fn(),
      onCreateNewRig,
      onSelectClip: vi.fn(),
      onCreateClip: vi.fn(),
      onUpdateClip: vi.fn(),
      onRecordBoneKeyframe: vi.fn(),
      onRecordRigKeyframe: vi.fn(),
      onTogglePlay: vi.fn(),
      onStop: vi.fn(),
      onGoToStart: vi.fn(),
      onSeek: vi.fn(),
    });
    expect(findByTestId(emptyTree, 'bone-timeline-empty-no-rig')).toBeDefined();
    const createRigBtn = findByTestId(emptyTree, 'bone-timeline-create-rig-btn');
    expect(createRigBtn).toBeDefined();
    (createRigBtn!.props.onClick as () => void)();
    expect(onCreateNewRig).toHaveBeenCalledTimes(1);

    // Populated rig + clip with bone keyframes
    const fixture = buildRiggedRectFixture();
    let clip = createAnimationClip({ pageId: fixture.pageId, name: 'Idle', durationMs: 1200 });
    const k0 = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 0, { rotationDeg: 0 });
    clip = k0.clip;
    const k1 = upsertBoneKeyframeInClip(clip, fixture.rig.id, fixture.rootBoneId, 600, { rotationDeg: 35 });
    clip = k1.clip;

    const onRecordBoneKeyframe = vi.fn();
    const onRecordRigKeyframe = vi.fn();
    const populatedTree = BoneAnimationTimeline({
      workspaceScope: 'component',
      rigs: [fixture.rig],
      selectedRigId: fixture.rig.id,
      selectedBoneId: fixture.rootBoneId,
      pageClips: [clip],
      activeClip: clip,
      playheadMs: 300,
      isPlaying: false,
      previewActive: true,
      onSelectRigAndBone: vi.fn(),
      onCreateNewRig: vi.fn(),
      onSelectClip: vi.fn(),
      onCreateClip: vi.fn(),
      onUpdateClip: vi.fn(),
      onRecordBoneKeyframe,
      onRecordRigKeyframe,
      onTogglePlay: vi.fn(),
      onStop: vi.fn(),
      onGoToStart: vi.fn(),
      onSeek: vi.fn(),
    });

    expect(findByTestId(populatedTree, 'bone-timeline-empty-no-rig')).toBeUndefined();
    expect(findByTestId(populatedTree, 'bone-timeline-ruler')).toBeDefined();
    expect(findByTestId(populatedTree, `bone-track-lane-${fixture.rootBoneId}`)).toBeDefined();
    expect(findByTestId(populatedTree, `bone-track-lane-${fixture.childBoneId}`)).toBeDefined();
    expect(findByTestId(populatedTree, `bone-kf-${fixture.rootBoneId}-${k0.keyframeId}`)).toBeDefined();
    expect(findByTestId(populatedTree, `bone-kf-${fixture.rootBoneId}-${k1.keyframeId}`)).toBeDefined();

    const recordBoneBtn = findByTestId(populatedTree, 'bone-timeline-record-bone-btn');
    (recordBoneBtn!.props.onClick as () => void)();
    expect(onRecordBoneKeyframe).toHaveBeenCalledWith(fixture.rig.id, fixture.rootBoneId);

    const recordRigBtn = findByTestId(populatedTree, 'bone-timeline-record-rig-btn');
    (recordRigBtn!.props.onClick as () => void)();
    expect(onRecordRigKeyframe).toHaveBeenCalledWith(fixture.rig.id);
  });
});
