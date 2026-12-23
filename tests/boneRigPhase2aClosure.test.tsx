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
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import {
  createComponentCanvasCommandClient,
  createMainCanvasCommandClient,
} from '../src/app/mainCanvasCommandClient';
import {
  evaluateWorkspacePlaybackDocument,
  preloadWorkspaceRigAnimationRuntime,
  useMotionPlayback,
} from '../src/app/workspace/useMotionPlayback';
import { createComponentInstance } from '../src/core/document/components';
import { createInitialProject } from '../src/core/document/factory';
import { migrateProjectToV2 } from '../src/core/document/migrations';
import { getActivePage } from '../src/core/document/project';
import type {
  AnimationClip,
  ComponentDefinition,
  DocumentRigPoseInput,
  FolioDocument,
  FolioProject,
  RectNode,
  RigDefinition,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import {
  applyAnimatedPosesToDocument,
  createAnimationClip,
  evaluateClipAtTime,
  evaluateComponentDocumentAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
} from '../src/engines/animation';
import { DocumentArtworkContent } from '../src/engines/canvas/artwork';
import { createRigidBoneBinding } from '../src/engines/rig';

function makeRect(id: string, x: number, y: number, w = 80, h = 40, rotation = 0): RectNode {
  return {
    id,
    type: 'rect',
    name: id,
    x,
    y,
    width: w,
    height: h,
    rotation,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#4f46e5',
      stroke: 'transparent',
      strokeWidth: 0,
      radius: 4,
    },
  };
}

function makeTwoBoneRig(
  rigId: string,
  bindings: RigDefinition['bindings'] = [],
  updatedAt = '2026-11-30T00:00:00.000Z',
): RigDefinition {
  return {
    id: rigId,
    name: `Rig ${rigId}`,
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 100, y: 100, rotationDeg: 0, pinned: true },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { anchor: true, rigid: true },
      },
      {
        id: 'arm',
        name: 'Arm',
        parentBoneId: 'root',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 80 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
    ],
    bindings,
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt,
  };
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

interface FlattenedSvgElement {
  tag: string;
  props: Record<string, unknown>;
}

function flattenSvgVNode(node: unknown, out: FlattenedSvgElement[] = []): FlattenedSvgElement[] {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) flattenSvgVNode(child, out);
    return out;
  }
  if (typeof node === 'object') {
    const vnode = node as VNode<Record<string, unknown>>;
    if (typeof vnode.type === 'function') {
      return flattenSvgVNode((vnode.type as (props: unknown) => unknown)(vnode.props), out);
    }
    if (typeof vnode.type === 'string') {
      out.push({ tag: vnode.type, props: vnode.props ?? {} });
    }
    if (vnode.props && 'children' in vnode.props) {
      flattenSvgVNode(vnode.props.children, out);
    }
  }
  return out;
}

function buildRiggedComponent(
  id: string,
  name: string,
  animations?: AnimationClip[],
): {
  component: ComponentDefinition;
  armNode: RectNode;
  shieldNode: RectNode;
  staticNode: RectNode;
  rig1: RigDefinition;
  rig2: RigDefinition;
} {
  const armNode = makeRect(`${id}-arm`, 180, 80, 40, 40, 0);
  const shieldNode = makeRect(`${id}-shield`, 220, 80, 40, 40, 0);
  const staticNode = makeRect(`${id}-badge`, 10, 10, 30, 30, 0);

  const baseRig1 = makeTwoBoneRig(`${id}-rig-1`, [], '2026-11-30T00:00:00.000Z');
  const armBinding = createRigidBoneBinding(baseRig1, 'arm', armNode, { id: `${id}-bind-arm` });
  const shieldBinding1 = createRigidBoneBinding(baseRig1, 'root', shieldNode, { id: `${id}-bind-shield-1` });
  const rig1: RigDefinition = {
    ...baseRig1,
    bindings: [armBinding, shieldBinding1],
  };

  const baseRig2 = makeTwoBoneRig(`${id}-rig-2`, [], '2026-11-30T00:00:00.000Z');
  const shieldBinding2 = createRigidBoneBinding(baseRig2, 'root', shieldNode, { id: `${id}-bind-shield-2` });
  const rig2: RigDefinition = {
    ...baseRig2,
    bindings: [shieldBinding2],
  };

  const component: ComponentDefinition = {
    id,
    name,
    scope: 'global',
    document: {
      id: `${id}-doc`,
      name,
      width: 400,
      height: 300,
      background: '#ffffff',
      nodes: [armNode, shieldNode, staticNode],
      rigs: [rig1, rig2],
    },
    ...(animations && animations.length > 0 ? { animations } : {}),
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
  };

  return { component, armNode, shieldNode, staticNode, rig1, rig2 };
}

describe('FOLIO Phase 2A Closure — Component Master Sync Rig Binding Cleanup', () => {
  it('removes dangling rig bindings when a node is deleted via Component Canvas sync, updates only changed rig.updatedAt, preserves other components, and supports Undo/Redo', () => {
    const project = createInitialProject('Component Rig Sync');
    const compA = buildRiggedComponent('comp-a', 'Hero Rigged');
    const compB = buildRiggedComponent('comp-b', 'Unrelated Rigged');
    const projectWithComponents: FolioProject = {
      ...project,
      components: [compA.component, compB.component],
    };

    const mainStore = createCanonicalEditorStore(createEditorState(projectWithComponents), {
      workspace: 'main',
    });
    const initialCompB = mainStore.getSnapshot().editorState.project.components.find((c) => c.id === 'comp-b')!;
    const mainClient = createMainCanvasCommandClient(mainStore);

    // Open Component Canvas buffer for comp-a and delete comp-a-arm inside Component Canvas
    const bufferProject = createComponentCanvasBufferProject(compA.component);
    const bufferStore = createCanonicalEditorStore(createEditorState(bufferProject), {
      workspace: 'component',
    });
    const componentClient = createComponentCanvasCommandClient(bufferStore);
    const syncSession = createComponentCanvasSyncSession(compA.component);

    const delRes = componentClient.deleteNodes([compA.armNode.id], 'Delete bound arm in Component Canvas');
    expect(delRes.status).toBe('applied');

    const editedBufferDoc = getActivePage(bufferStore.getSnapshot().editorState.project).document;
    const syncAction = createComponentCanvasSyncAction(compA.component, editedBufferDoc, syncSession);
    expect(syncAction).not.toBeNull();

    const syncTimestamp = '2026-11-30T12:34:56.000Z';
    const syncRes = mainClient.syncComponentDocument(
      {
        componentId: syncAction!.componentId,
        document: syncAction!.document,
        updatedAt: syncTimestamp,
        expectedUpdatedAt: syncAction!.expectedUpdatedAt,
        expectedMasterDocument: syncAction!.expectedMasterDocument,
      },
      'Sync Component Canvas deletion to master',
    );
    expect(syncRes.status).toBe('applied');

    const afterSyncProject = mainStore.getSnapshot().editorState.project;
    expect(validateProject(afterSyncProject).ok).toBe(true);

    const updatedCompA = afterSyncProject.components.find((c) => c.id === 'comp-a')!;
    const updatedCompB = afterSyncProject.components.find((c) => c.id === 'comp-b')!;

    // comp-a arm deleted, rig-1 preserved with bones and shield binding only, rig-2 untouched
    expect(updatedCompA.document.nodes.some((n) => n.id === compA.armNode.id)).toBe(false);
    expect(updatedCompA.document.rigs).toHaveLength(2);
    const syncedRig1 = updatedCompA.document.rigs!.find((r) => r.id === compA.rig1.id)!;
    const syncedRig2 = updatedCompA.document.rigs!.find((r) => r.id === compA.rig2.id)!;
    expect(syncedRig1.bones).toHaveLength(2);
    expect(syncedRig1.bindings.map((b) => b.targetNodeId)).toEqual([compA.shieldNode.id]);
    expect(syncedRig2.bindings.map((b) => b.targetNodeId)).toEqual([compA.shieldNode.id]);
    expect(syncedRig2.updatedAt).toBe('2026-11-30T00:00:00.000Z');

    // Unrelated comp-b completely untouched (strict reference identity preserved)
    expect(updatedCompB).toBe(initialCompB);
    expect(updatedCompB.document.rigs![0].bindings).toHaveLength(2);

    // Undo restores BOTH the deleted node AND the original rig binding!
    const undoRes = mainClient.undo();
    expect(undoRes.status).toBe('applied');
    const afterUndoCompA = mainStore.getSnapshot().editorState.project.components.find((c) => c.id === 'comp-a')!;
    expect(afterUndoCompA.document.nodes.some((n) => n.id === compA.armNode.id)).toBe(true);
    expect(afterUndoCompA.document.rigs![0].bindings.map((b) => b.targetNodeId)).toEqual([
      compA.armNode.id,
      compA.shieldNode.id,
    ]);

    // Redo removes BOTH the node AND the dangling binding again!
    const redoRes = mainClient.redo();
    expect(redoRes.status).toBe('applied');
    const afterRedoCompA = mainStore.getSnapshot().editorState.project.components.find((c) => c.id === 'comp-a')!;
    expect(afterRedoCompA.document.nodes.some((n) => n.id === compA.armNode.id)).toBe(false);
    expect(afterRedoCompA.document.rigs![0].bindings.map((b) => b.targetNodeId)).toEqual([
      compA.shieldNode.id,
    ]);
  });

  it('cleans stale bindings directly in sync-component-document even when action.document.rigs was not pre-cleaned, updates rig.updatedAt, and accounts for cleanup in structural equality', () => {
    const project = createInitialProject('Direct Sync Rig Cleanup');
    const compA = buildRiggedComponent('comp-direct', 'Direct Sync');
    const projectWithComp: FolioProject = {
      ...project,
      components: [compA.component],
    };

    const store = createCanonicalEditorStore(createEditorState(projectWithComp), { workspace: 'main' });
    const client = createMainCanvasCommandClient(store);

    // Simulate a sync payload where armNode was removed from nodes[] BUT action.document.rigs still carries the stale binding
    const uncleanedNextDoc: FolioDocument = {
      ...compA.component.document,
      nodes: compA.component.document.nodes.filter((n) => n.id !== compA.armNode.id),
      rigs: compA.component.document.rigs, // still contains armBinding!
    };
    const syncTime = '2026-11-30T15:00:00.000Z';

    const res = client.syncComponentDocument(
      {
        componentId: compA.component.id,
        document: uncleanedNextDoc,
        updatedAt: syncTime,
        expectedUpdatedAt: compA.component.updatedAt,
        expectedMasterDocument: compA.component.document,
      },
      'Direct sync with stale rig binding',
    );
    expect(res.status).toBe('applied');

    const synced = store.getSnapshot().editorState.project.components[0];
    const rig1 = synced.document.rigs!.find((r) => r.id === compA.rig1.id)!;
    const rig2 = synced.document.rigs!.find((r) => r.id === compA.rig2.id)!;

    // Dangling binding removed, rig1 updatedAt updated to syncTime, untouched rig2 updatedAt preserved
    expect(rig1.bindings.map((b) => b.targetNodeId)).toEqual([compA.shieldNode.id]);
    expect(rig1.updatedAt).toBe(syncTime);
    expect(rig2.bindings.map((b) => b.targetNodeId)).toEqual([compA.shieldNode.id]);
    expect(rig2.updatedAt).toBe('2026-11-30T00:00:00.000Z');

    // Re-syncing the exact same uncleaned payload must now recognize equality against the cleaned canonical doc -> no-op
    const noOpRes = client.syncComponentDocument(
      {
        componentId: synced.id,
        document: uncleanedNextDoc,
        updatedAt: '2026-11-30T15:01:00.000Z',
        expectedUpdatedAt: synced.updatedAt,
        expectedMasterDocument: synced.document,
      },
      'Re-sync already-clean document',
    );
    expect(noOpRes.status).toBe('no-op');

    // Undo restores the deleted node AND the binding, Redo removes both again
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.components[0].document.rigs![0].bindings).toHaveLength(2);
    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.components[0].document.rigs![0].bindings).toHaveLength(1);
  });

  it('persists cleanup when currentComponent already contains a dangling binding and sync supplies the same node list', () => {
    const project = createInitialProject('Dirty Master Self-Heal');
    const compA = buildRiggedComponent('comp-dirty', 'Dirty Master');
    // Force a pre-existing dangling binding on the canonical master document
    const dirtyDoc: FolioDocument = {
      ...compA.component.document,
      nodes: compA.component.document.nodes.filter((n) => n.id !== compA.armNode.id),
      rigs: compA.component.document.rigs,
    };
    const dirtyComp: ComponentDefinition = {
      ...compA.component,
      document: dirtyDoc,
    };
    const state = createEditorState({ ...project, components: [dirtyComp] });
    const liveDirtyDoc = state.project.components[0].document;

    const nextState = editorReducer(state, {
      type: 'sync-component-document',
      componentId: dirtyComp.id,
      expectedMasterDocument: liveDirtyDoc,
      expectedUpdatedAt: dirtyComp.updatedAt,
      document: { ...liveDirtyDoc },
      updatedAt: '2026-11-30T16:00:00.000Z',
    });

    // Equality check compares against cleanedDocument -> detects difference and persists cleaned bindings!
    expect(nextState).not.toBe(state);
    expect(nextState.project.components[0].document.rigs![0].bindings.map((b) => b.targetNodeId)).toEqual([
      compA.shieldNode.id,
    ]);
    expect(nextState.project.components[0].document.rigs![0].updatedAt).toBe('2026-11-30T16:00:00.000Z');
  });
});

describe('FOLIO Phase 2A Closure — Unified Motion Runtime Integration (Playback + Component Instance + Canvas)', () => {
  it('preserves bit-identical Phase 1 behavior when document has no rigs (including looping clip endpoint scrubbing)', () => {
    const rect = makeRect('box-1', 40, 50, 100, 60, 0);
    const doc: FolioDocument = {
      id: 'doc-no-rig',
      name: 'No Rig Doc',
      width: 800,
      height: 600,
      background: '#ffffff',
      nodes: [rect],
    };
    const clip: AnimationClip = {
      ...createAnimationClip({ pageId: 'page-1', name: 'Slide', durationMs: 1000, autoplay: true, loop: true }),
      tracks: [
        {
          id: 't-x',
          targetNodeId: 'box-1',
          property: 'x',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 40, easing: 'linear' },
            { id: 'k1', timeMs: 1000, value: 240, easing: 'linear' },
          ],
        },
        {
          id: 't-rot',
          targetNodeId: 'box-1',
          property: 'rotation',
          keyframes: [
            { id: 'kr0', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'kr1', timeMs: 1000, value: 90, easing: 'linear' },
          ],
        },
      ],
    };

    // Inactive playback returns exact original document reference
    const idleDoc = evaluateWorkspacePlaybackDocument({
      document: doc,
      activeClip: clip,
      playheadMs: 500,
      isMotionSurfaceActive: false,
      isPlaying: false,
      previewActive: false,
    });
    expect(idleDoc).toBe(doc);

    // Midpoint and exact endpoint (1000ms on a looping clip) match Phase 1 evaluateClipAtTime exactly
    for (const t of [0, 500, 1000]) {
      const phase1Doc = applyAnimatedPosesToDocument(doc, evaluateClipAtTime(clip, t));
      const unifiedDoc = evaluateWorkspacePlaybackDocument({
        document: doc,
        activeClip: clip,
        playheadMs: t,
        isMotionSurfaceActive: true,
        isPlaying: false,
        previewActive: true,
      });
      expect(unifiedDoc.nodes[0].x).toBeCloseTo(phase1Doc.nodes[0].x, 4);
      expect(unifiedDoc.nodes[0].y).toBeCloseTo(phase1Doc.nodes[0].y, 4);
      expect(unifiedDoc.nodes[0].rotation).toBeCloseTo(phase1Doc.nodes[0].rotation, 4);
    }
  });

  it('evaluates rigs deterministically through useMotionPlayback & evaluateWorkspacePlaybackDocument, moves bound nodes with BonePose, leaves unbound nodes untouched, and composes keyframe + rig by priority without mutating AST', async () => {
    await preloadWorkspaceRigAnimationRuntime();
    const project = createInitialProject('Playback Rig Integration');
    const page = getActivePage(project);
    const boundNode = makeRect('bound-arm', 180, 80, 40, 40, 0);
    const unboundNode = makeRect('unbound-bg', 15, 25, 60, 60, 12);

    const rigBase = makeTwoBoneRig('rig-main');
    const binding = createRigidBoneBinding(rigBase, 'arm', boundNode, { id: 'bind-arm' });
    const rig: RigDefinition = { ...rigBase, bindings: [binding] };

    const doc: FolioDocument = deepFreeze({
      ...page.document,
      nodes: [boundNode, unboundNode],
      rigs: [rig],
    });

    const clip: AnimationClip = {
      ...createAnimationClip({ pageId: page.id, name: 'Fade & Move', durationMs: 1000, autoplay: true, loop: false }),
      tracks: [
        {
          id: 'tr-opacity',
          targetNodeId: 'bound-arm',
          property: 'opacity',
          keyframes: [
            { id: 'ko0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'ko1', timeMs: 1000, value: 0.4, easing: 'linear' },
          ],
        },
        {
          id: 'tr-x',
          targetNodeId: 'bound-arm',
          property: 'x',
          keyframes: [
            { id: 'kx0', timeMs: 0, value: 180, easing: 'linear' },
            { id: 'kx1', timeMs: 1000, value: 500, easing: 'linear' },
          ],
        },
      ],
    };

    const pageWithRig = { ...page, document: doc };
    const riggedProject: FolioProject = {
      ...project,
      pages: [pageWithRig],
      animations: [clip],
    };

    // 1. Rest pose (no BonePose input): deterministic, preserves bound rest position & rotation
    const restDoc = evaluateWorkspacePlaybackDocument({
      document: doc,
      activeClip: null,
      playheadMs: 0,
      isMotionSurfaceActive: false,
      isPlaying: false,
      previewActive: false,
    });
    expect(restDoc.nodes.find((n) => n.id === 'bound-arm')!.x).toBeCloseTo(180, 3);
    expect(restDoc.nodes.find((n) => n.id === 'bound-arm')!.y).toBeCloseTo(80, 3);
    expect(restDoc.nodes.find((n) => n.id === 'bound-arm')!.rotation).toBeCloseTo(0, 3);
    expect(restDoc.nodes.find((n) => n.id === 'unbound-bg')).toEqual(unboundNode);

    // 2. Posed BonePose through actual useMotionPlayback hook (main workspace)
    const rigPoseInput: DocumentRigPoseInput = {
      'rig-main': {
        root: { rotationDeg: 90 },
      },
    };
    const store = createCanonicalEditorStore(createEditorState(riggedProject));
    const client = createMainCanvasCommandClient(store);
    const controller = useMotionPlayback({
      workspaceScope: 'main',
      project: riggedProject,
      activePage: pageWithRig,
      selectedNodeIds: [],
      rigPosesByRigId: rigPoseInput,
      commandClient: client,
      onNotice: () => {},
    });

    const hookBound = controller.animatedMainDocument.nodes.find((n) => n.id === 'bound-arm')!;
    const hookUnbound = controller.animatedMainDocument.nodes.find((n) => n.id === 'unbound-bg')!;
    // Root at (100,100) rotated +90° CW -> arm center (200,100) rotates to (100,200) -> top-left (80,180), rot 90°
    expect(hookBound.x).toBeCloseTo(80, 2);
    expect(hookBound.y).toBeCloseTo(180, 2);
    expect(hookBound.rotation).toBeCloseTo(90, 2);
    // Unbound node completely untouched
    expect(hookUnbound).toEqual(unboundNode);

    // 3. Keyframe clip + Rig priority composition (default: clip=100, rig=200 -> rig wins x/y/rot, clip drives opacity)
    const composedDefault = evaluateDocumentWithRigsAtTime(doc, [clip], 1000, rigPoseInput);
    const composedNode = composedDefault.document.nodes.find((n) => n.id === 'bound-arm')!;
    expect(composedNode.opacity).toBeCloseTo(0.4, 3);
    expect(composedNode.x).toBeCloseTo(80, 2);
    expect(composedNode.y).toBeCloseTo(180, 2);
    expect(composedNode.rotation).toBeCloseTo(90, 2);

    // Reversed priority (clipPriority=300 > rigPriority=200 -> clip overrides x, rig still drives y & rotation)
    const composedClipWins = evaluateDocumentWithRigsAtTime(doc, [clip], 1000, rigPoseInput, {
      clipPriority: 300,
      rigPriority: 200,
    });
    const clipWinsNode = composedClipWins.document.nodes.find((n) => n.id === 'bound-arm')!;
    expect(clipWinsNode.x).toBeCloseTo(500, 2);
    expect(clipWinsNode.y).toBeCloseTo(180, 2);
    expect(clipWinsNode.rotation).toBeCloseTo(90, 2);
    expect(clipWinsNode.opacity).toBeCloseTo(0.4, 3);

    // Canonical frozen AST was never mutated
    expect(doc.nodes[0].x).toBe(180);
    expect(doc.nodes[0].y).toBe(80);
    expect(doc.nodes[0].rotation).toBe(0);
  });

  it('evaluates Component Instance animations + rigs consistently in one pass with strict sibling isolation and zero cross-instance leakage', () => {
    const compClip: AnimationClip = {
      ...createAnimationClip({ pageId: 'component-master', name: 'Pulse', durationMs: 1000, autoplay: true, loop: true }),
      tracks: [
        {
          id: 'c-op',
          targetNodeId: 'hero-arm',
          property: 'opacity',
          keyframes: [
            { id: 'co0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'co1', timeMs: 500, value: 0.5, easing: 'linear' },
            { id: 'co2', timeMs: 1000, value: 1, easing: 'linear' },
          ],
        },
        {
          id: 'c-static-x',
          targetNodeId: 'hero-badge',
          property: 'x',
          keyframes: [
            { id: 'cx0', timeMs: 0, value: 10, easing: 'linear' },
            { id: 'cx1', timeMs: 500, value: 60, easing: 'linear' },
          ],
        },
      ],
    };

    const { component, rig1 } = buildRiggedComponent('hero', 'Hero Character', [compClip]);
    deepFreeze(component);

    // Verify component without rigs matches evaluateComponentDocumentAtTime identically
    const noRigComp: ComponentDefinition = {
      ...component,
      document: { ...component.document, rigs: undefined },
    };
    const phase1CompDoc = evaluateComponentDocumentAtTime(noRigComp.document, noRigComp.animations, 500);
    const unifiedNoRig = evaluateComponentInstanceWithRigsAtTime(noRigComp, 'inst-plain', 500);
    expect(unifiedNoRig.document.nodes).toEqual(phase1CompDoc.nodes);

    // Two sibling instances of the SAME rigged + animated component with DIFFERENT BonePoses
    const evalA = evaluateComponentInstanceWithRigsAtTime(component, 'inst-a', 500, {
      [rig1.id]: { root: { rotationDeg: 0 } },
    });
    const evalB = evaluateComponentInstanceWithRigsAtTime(component, 'inst-b', 500, {
      [rig1.id]: { root: { rotationDeg: 90 } },
    });

    const armA = evalA.document.nodes.find((n) => n.id === 'hero-arm')!;
    const armB = evalB.document.nodes.find((n) => n.id === 'hero-arm')!;
    const badgeA = evalA.document.nodes.find((n) => n.id === 'hero-badge')!;
    const badgeB = evalB.document.nodes.find((n) => n.id === 'hero-badge')!;

    // Both receive animation clip channels (opacity 0.5 on arm, x 60 on unbound badge)
    expect(armA.opacity).toBeCloseTo(0.5, 3);
    expect(armB.opacity).toBeCloseTo(0.5, 3);
    expect(badgeA.x).toBeCloseTo(60, 2);
    expect(badgeB.x).toBeCloseTo(60, 2);

    // Sibling rig poses are strictly isolated!
    expect(armA.x).toBeCloseTo(180, 2);
    expect(armA.y).toBeCloseTo(80, 2);
    expect(armA.rotation).toBeCloseTo(0, 2);

    expect(armB.x).toBeCloseTo(80, 2);
    expect(armB.y).toBeCloseTo(180, 2);
    expect(armB.rotation).toBeCloseTo(90, 2);

    // Runtime IDs and scopedPoses are properly scoped and consistent with composed poses
    expect(evalA.rigs.results[0].scopedRigId).toBe(`inst-a__${rig1.id}`);
    expect(evalB.rigs.results[0].scopedRigId).toBe(`inst-b__${rig1.id}`);
    expect(evalB.rigs.results[0].bonesById.root.scopedBoneId).toBe('inst-b__root');
    expect(evalB.scopedPoses['inst-b__hero-arm']?.rotation).toBeCloseTo(90, 2);
    expect(evalB.scopedPoses['inst-b__hero-arm']?.opacity).toBeCloseTo(0.5, 3);
    expect(evalA.scopedPoses['inst-b__hero-arm']).toBeUndefined();

    // Respects Component playback policy (`hasLogicControl: true` suppresses default autoplay unless explicit)
    const logicControlled = evaluateComponentInstanceWithRigsAtTime(
      { ...component, nodeLogicEnabled: true },
      'inst-logic',
      500,
      { [rig1.id]: { root: { rotationDeg: 90 } } },
      { hasLogicControl: true },
    );
    // Clip has explicit autoplay: true so it still runs; with autoplay: false it does not
    expect(logicControlled.document.nodes.find((n) => n.id === 'hero-arm')!.rotation).toBeCloseTo(90, 2);

    const pausedComp: ComponentDefinition = {
      ...component,
      nodeLogicEnabled: true,
      animations: [{ ...compClip, autoplay: false }],
    };
    const pausedEval = evaluateComponentInstanceWithRigsAtTime(
      pausedComp,
      'inst-paused',
      500,
      { [rig1.id]: { root: { rotationDeg: 45 } } },
      { hasLogicControl: true },
    );
    // Animation clip did not autoplay under logic control -> opacity stays 1, while Rig FK still rotates bound arm to 45°!
    expect(pausedEval.document.nodes.find((n) => n.id === 'hero-arm')!.opacity).toBe(1);
    expect(pausedEval.document.nodes.find((n) => n.id === 'hero-arm')!.rotation).toBeCloseTo(45, 2);
  });

  it('renders two sibling Component Instances in Canvas artwork.tsx with independent Rig poses, zero cross-instance leakage, and zero extra DOM wrappers', async () => {
    const animationRuntime = await import('../src/engines/canvas/animationFrameDom');
    await animationRuntime.preloadCanvasAnimationFrameRuntime({ componentWorkload: true });
    const { component, rig1, rig2 } = buildRiggedComponent('canvas-hero', 'Canvas Hero');
    const instA = { ...createComponentInstance(component, 0, 0), id: 'inst-canvas-a' };
    const instB = { ...createComponentInstance(component, 420, 0), id: 'inst-canvas-b' };

    const pageDoc: FolioDocument = {
      id: 'page-canvas-doc',
      name: 'Canvas Rig Instances',
      width: 900,
      height: 400,
      background: '#ffffff',
      nodes: [instA, instB],
    };

    const tree = DocumentArtworkContent({
      document: pageDoc,
      components: [component],
      maskPrefix: 'test-rig-canvas',
      instanceRigPosesByPath: {
        'inst-canvas-a': {
          [rig1.id]: { root: { rotationDeg: 0 } },
          [rig2.id]: { root: { rotationDeg: 0 } },
        },
        'inst-canvas-b': {
          [rig1.id]: { root: { rotationDeg: 90 } },
          [rig2.id]: { root: { rotationDeg: 45 } },
        },
      },
    });

    const elements = flattenSvgVNode(tree);
    // Find the two rendered component-instance artwork groups
    const instanceGroups = elements.filter(
      (el) => el.tag === 'g' && el.props.class === 'canvas-node component-instance-artwork',
    );
    expect(instanceGroups).toHaveLength(2);

    // Extract rendered rect nodes inside each instance (excluding the transparent hit rect and artboard bg)
    const renderedRects = elements.filter(
      (el) => el.tag === 'rect' && el.props.fill === '#4f46e5',
    );
    // 3 primitive rects per instance * 2 instances = 6 rects (zero duplicate/wrapper geometry!)
    expect(renderedRects).toHaveLength(6);

    const instARects = renderedRects.slice(0, 3);
    const instBRects = renderedRects.slice(3, 6);

    // Instance A arm stays at (180, 80) with no rotation transform
    expect(Number(instARects[0].props.x)).toBeCloseTo(180, 2);
    expect(Number(instARects[0].props.y)).toBeCloseTo(80, 2);

    // Instance B arm rotated by +90° via rig1 around (100,100) -> top-left (80, 180)
    expect(Number(instBRects[0].props.x)).toBeCloseTo(80, 2);
    expect(Number(instBRects[0].props.y)).toBeCloseTo(180, 2);
    const rotated90Groups = elements.filter(
      (el) => el.tag === 'g' && typeof el.props.transform === 'string' && el.props.transform.includes('rotate(90'),
    );
    const rotated45Groups = elements.filter(
      (el) => el.tag === 'g' && typeof el.props.transform === 'string' && el.props.transform.includes('rotate(45'),
    );
    // Only Instance B's arm has rotate(90) (rig1) and shield has rotate(45) (rig2); Instance A has 0 rotated groups
    expect(rotated90Groups).toHaveLength(1);
    expect(rotated45Groups).toHaveLength(1);

    // Unbound badge rect stays at (10, 10) in BOTH instances
    expect(Number(instARects[2].props.x)).toBeCloseTo(10, 2);
    expect(Number(instBRects[2].props.x)).toBeCloseTo(10, 2);
  });
});

describe('FOLIO Phase 2A Closure — Security, Coalesced History & .flop v2 Persistence Audit', () => {
  it('coalesces repeated rig.update commands into one atomic Undo/Redo step and survives .flop v2 JSON & ZIP round-trip without bumping formatVersion', async () => {
    const project = createInitialProject('Rig Persistence & Coalesce');
    const page = getActivePage(project);
    const node = page.document.nodes[0];
    const rigV0 = makeTwoBoneRig('rig-persist');
    const binding = createRigidBoneBinding(rigV0, 'arm', node, { id: 'bind-main-0' });
    const initialRig: RigDefinition = { ...rigV0, bindings: [binding] };

    const store = createCanonicalEditorStore(createEditorState(project), { workspace: 'main' });
    const client = createMainCanvasCommandClient(store);

    expect(client.createRig(initialRig).status).toBe('applied');

    // Perform 3 rapid coalesced updates (e.g. dragging root anchor)
    for (const x of [120, 140, 160]) {
      const nextRig: RigDefinition = {
        ...initialRig,
        rootAnchor: { ...initialRig.rootAnchor, x },
        updatedAt: `2026-11-30T10:00:0${x / 20}.000Z`,
      };
      const res = client.updateRig(nextRig, 'Move rig anchor', 'rig-anchor-drag');
      expect(res.status).toBe('applied');
    }

    const updatedProject = store.getSnapshot().editorState.project;
    expect(getActivePage(updatedProject).document.rigs![0].rootAnchor.x).toBe(160);

    // One single Undo collapses all 3 coalesced updates back to x=100!
    expect(client.undo().status).toBe('applied');
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs![0].rootAnchor.x).toBe(100);

    // One single Redo restores x=160!
    expect(client.redo().status).toBe('applied');
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs![0].rootAnchor.x).toBe(160);

    // Add a rigged component as well so both Page and Component rigs are tested in .flop v2 round-trip
    const compRigged = buildRiggedComponent('comp-flop', 'Flop Rigged');
    expect(client.createComponent(compRigged.component).status).toBe('applied');
    const finalProject = store.getSnapshot().editorState.project;
    expect(finalProject.formatVersion).toBe(2);

    // 1. .flop v2 JSON round-trip
    const flopJson = serializeProjectToFlopJson(finalProject);
    const parsedJson = parseProjectJsonSafe(flopJson);
    const validatedJson = validateProject(parsedJson);
    expect(validatedJson.ok).toBe(true);
    if (validatedJson.ok && validatedJson.project) {
      expect(validatedJson.project.formatVersion).toBe(2);
      expect(getActivePage(validatedJson.project).document.rigs).toHaveLength(1);
      expect(getActivePage(validatedJson.project).document.rigs![0].rootAnchor.x).toBe(160);
      expect(validatedJson.project.components[0].document.rigs).toHaveLength(2);
    }

    // 2. .flop v2 ZIP archive round-trip
    const zipBytes = await serializeProjectToFlopZip(finalProject);
    const unzipped = await parseFlopZipArchive(zipBytes);
    expect(unzipped.formatVersion).toBe(2);
    expect(getActivePage(unzipped).document.rigs![0].rootAnchor.x).toBe(160);
    expect(unzipped.components[0].document.rigs).toHaveLength(2);

    // 3. Legacy .flop v2 without `rigs` field still migrates and validates cleanly
    const legacyRaw = JSON.parse(flopJson) as Record<string, unknown>;
    const legacyPages = legacyRaw.pages as Array<{ document: Record<string, unknown> }>;
    delete legacyPages[0].document.rigs;
    const legacyComps = legacyRaw.components as Array<{ document: Record<string, unknown> }>;
    delete legacyComps[0].document.rigs;
    const migratedLegacy = migrateProjectToV2(legacyRaw);
    expect(migratedLegacy.formatVersion).toBe(2);
    expect(getActivePage(migratedLegacy).document.rigs).toBeUndefined();
    expect(validateProject(migratedLegacy).ok).toBe(true);
  });
});
