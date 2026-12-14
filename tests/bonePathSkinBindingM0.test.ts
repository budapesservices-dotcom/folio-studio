import { describe, expect, it } from 'vitest';
import type {
  BonePathPointWeights,
  BonePathSkinBinding,
  FolioDocument,
  PathNode,
  RigDefinition,
} from '../src/core/document/types';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  createPathSkinTopology,
  validateRigPathSkinBindingsAgainstNodes,
} from '../src/core/document/pathSkinning';
import { cleanupDocumentDanglingRigBindings } from '../src/core/document/nodeReferenceCleanup';
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import { bindPathPointsToRig } from '../src/engines/rig/pathSkinAuthoring';
import { deleteBoneSafely } from '../src/engines/rig/rigAuthoring';
import { isRigDefinition } from '../src/core/document/validation';
import { isDocument } from '../src/core/document/validation/nodesAndDocument';

function makePathNode(): PathNode {
  return {
    id: 'path-character',
    type: 'path',
    name: 'Character Silhouette',
    x: 0,
    y: 0,
    width: 120,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'point-head', x: 60, y: 0, pointType: 'smooth', handleOut: { x: 12, y: 0 } },
      { id: 'point-shoulder', x: 110, y: 32, pointType: 'smooth' },
      { id: 'point-hip', x: 60, y: 96, pointType: 'smooth' },
      { id: 'point-foot', x: 10, y: 32, pointType: 'smooth' },
    ],
    closed: true,
    style: { fill: '#ffffff', stroke: '#111111', strokeWidth: 1 },
  };
}

function makeRig(): RigDefinition {
  return {
    id: 'rig-character',
    name: 'Character Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-root',
    rootAnchor: { x: 60, y: 0, pinned: true },
    bones: [
      {
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 50 },
        joint: { type: 'hinge' },
        capabilities: { anchor: true },
      },
      {
        id: 'bone-arm',
        name: 'Arm',
        parentBoneId: 'bone-root',
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'hinge' },
        capabilities: {},
      },
    ],
    bindings: [],
  };
}

function addSkinBinding(rig: RigDefinition, node = makePathNode()): RigDefinition {
  const pointWeights: BonePathPointWeights[] = [
    {
      pointId: 'point-head',
      influences: [
        { boneId: 'bone-root', weight: 2 },
        { boneId: 'bone-arm', weight: 2 },
      ],
    },
    {
      pointId: 'point-shoulder',
      influences: [{ boneId: 'bone-arm', weight: 1 }],
    },
    {
      pointId: 'point-hip',
      influences: [{ boneId: 'bone-root', weight: 1 }],
    },
  ];
  const result = bindPathPointsToRig(rig, node, pointWeights, {
    bindingId: 'skin-character',
    now: '2026-12-15T00:00:00.000Z',
  });
  if (!result.ok || !result.binding) throw new Error(result.reason ?? 'Failed to author test skin binding.');
  return result.rig;
}

function withDocument(document: FolioDocument) {
  const base = createInitialProject('Path Skin M0');
  const page = getActivePage(base);
  return {
    ...base,
    pages: base.pages.map((item) => item.id === page.id ? { ...item, document } : item),
  };
}

describe('Bone Rig Path Skin Binding — M0 data contract', () => {
  it('keeps legacy rig documents valid when the optional pathSkinBindings field is absent', () => {
    expect(isRigDefinition(makeRig())).toBe(true);
  });

  it('authors stable point-ID weights and normalizes influences to one', () => {
    const node = makePathNode();
    const result = bindPathPointsToRig(
      makeRig(),
      node,
      [{
        pointId: 'point-head',
        influences: [
          { boneId: 'bone-root', weight: 2 },
          { boneId: 'bone-arm', weight: 2 },
        ],
      }],
      { bindingId: 'skin-normalized' },
    );

    expect(result.ok).toBe(true);
    expect(result.binding?.topologySignature).toBe(createPathSkinTopology(node)?.signature);
    expect(result.binding?.pointWeights[0].influences).toEqual([
      { boneId: 'bone-root', weight: 0.5 },
      { boneId: 'bone-arm', weight: 0.5 },
    ]);
    expect(isRigDefinition(result.rig)).toBe(true);
  });

  it('preserves very small positive influences instead of rounding them to zero', () => {
    const result = bindPathPointsToRig(
      makeRig(),
      makePathNode(),
      [{
        pointId: 'point-head',
        influences: [
          { boneId: 'bone-root', weight: 1 },
          { boneId: 'bone-arm', weight: 1e-12 },
        ],
      }],
    );
    expect(result.ok).toBe(true);
    expect(result.binding?.pointWeights[0].influences[1].weight).toBeGreaterThan(0);
  });

  it('rejects invalid influence references and conflicting rigid/path-skin ownership', () => {
    const node = makePathNode();
    const validRig = addSkinBinding(makeRig(), node);
    expect(isRigDefinition(validRig)).toBe(true);

    const unknownBone = {
      ...validRig,
      pathSkinBindings: validRig.pathSkinBindings!.map((binding) => ({
        ...binding,
        pointWeights: binding.pointWeights.map((entry) => ({
          ...entry,
          influences: [{ boneId: 'missing-bone', weight: 1 }],
        })),
      })),
    };
    expect(isRigDefinition(unknownBone)).toBe(false);

    const unnormalized = {
      ...validRig,
      pathSkinBindings: validRig.pathSkinBindings!.map((binding) => ({
        ...binding,
        pointWeights: [{
          pointId: 'point-head',
          influences: [
            { boneId: 'bone-root', weight: 0.25 },
            { boneId: 'bone-arm', weight: 0.25 },
          ],
        }],
      })),
    };
    expect(isRigDefinition(unnormalized)).toBe(false);

    const conflicting = {
      ...validRig,
      bindings: [{
        id: 'rigid-path',
        kind: 'rigid' as const,
        boneId: 'bone-root',
        targetNodeId: node.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      }],
    };
    expect(isRigDefinition(conflicting)).toBe(false);
  });

  it('validates topology and point references against the actual PathNode in a document', () => {
    const node = makePathNode();
    const rig = addSkinBinding(makeRig(), node);
    const document = { ...createInitialProject('Validation').pages[0].document, nodes: [node], rigs: [rig] };

    expect(validateRigPathSkinBindingsAgainstNodes(rig, [node]).valid).toBe(true);
    expect(isDocument(document)).toBe(true);

    const changedPath = { ...node, points: node.points.filter((point) => point.id !== 'point-shoulder') };
    expect(validateRigPathSkinBindingsAgainstNodes(rig, [changedPath]).valid).toBe(false);
    expect(isDocument({ ...document, nodes: [changedPath] })).toBe(false);
  });

  it('reconciles point deletion by stable ID and removes a binding only when no weighted points survive', () => {
    const originalPath = makePathNode();
    const rig = addSkinBinding(makeRig(), originalPath);
    const document = { ...createInitialProject('Reconcile').pages[0].document, nodes: [originalPath], rigs: [rig] };
    const editedPath = { ...originalPath, points: originalPath.points.filter((point) => point.id !== 'point-shoulder') };
    const reconciled = cleanupDocumentDanglingRigBindings({
      ...document,
      nodes: [editedPath],
    });

    const nextBinding: BonePathSkinBinding | undefined = reconciled.document.rigs?.[0].pathSkinBindings?.[0];
    expect(nextBinding?.pointWeights.map((entry) => entry.pointId)).toEqual([
      'point-head',
      'point-hip',
    ]);
    expect(nextBinding?.topologySignature).toBe(createPathSkinTopology(editedPath)?.signature);
    expect(validateRigPathSkinBindingsAgainstNodes(reconciled.document.rigs![0], [editedPath]).valid).toBe(true);

    const noWeightedPoints = {
      ...editedPath,
      points: editedPath.points.filter((point) => point.id === 'point-foot'),
    };
    const removed = cleanupDocumentDanglingRigBindings({
      ...reconciled.document,
      nodes: [noWeightedPoints],
    });
    expect(removed.document.rigs?.[0].pathSkinBindings).toBeUndefined();
    expect(removed.removedBindingCount).toBe(1);
  });

  it('reconciles path edits in the editor reducer without mutating the source rig', () => {
    const originalPath = makePathNode();
    const rig = addSkinBinding(makeRig(), originalPath);
    const base = createInitialProject('Reducer Reconcile');
    const page = getActivePage(base);
    const document = { ...page.document, nodes: [originalPath], rigs: [rig] };
    const project = withDocument(document);
    const state = createEditorState(project);
    const editedPath = { ...originalPath, points: originalPath.points.filter((point) => point.id !== 'point-shoulder') };

    const next = editorReducer(state, {
      type: 'edit-node',
      node: editedPath,
      coalesceKey: 'path-anchor-edit',
    });
    const nextRig = getActivePage(next.project).document.rigs![0];

    expect(nextRig.pathSkinBindings?.[0].pointWeights.map((entry) => entry.pointId)).toEqual([
      'point-head',
      'point-hip',
    ]);
    expect(nextRig.pathSkinBindings?.[0].topologySignature).toBe(createPathSkinTopology(editedPath)?.signature);
    expect(rig.pathSkinBindings?.[0].pointWeights).toHaveLength(3);
  });

  it('renormalizes surviving weights when a bone is deleted', () => {
    const path = makePathNode();
    const rig = addSkinBinding(makeRig(), path);
    const deleted = deleteBoneSafely(rig, 'bone-arm');
    const nextRig = deleted.nextRig!;

    expect(nextRig.pathSkinBindings?.[0].pointWeights[0].influences).toEqual([
      { boneId: 'bone-root', weight: 1 },
    ]);
    expect(nextRig.pathSkinBindings?.[0].pointWeights.map((entry) => entry.pointId)).toEqual([
      'point-head',
      'point-hip',
    ]);
    expect(isRigDefinition(nextRig)).toBe(true);
  });

  it('removes path-skin references when their target PathNode is deleted', () => {
    const node = makePathNode();
    const rig = addSkinBinding(makeRig(), node);
    const base = createInitialProject('Delete Path Reference');
    const page = getActivePage(base);
    const document = { ...page.document, nodes: [node], rigs: [rig] };
    const project = withDocument(document);
    const state = createEditorState(project);

    const next = editorReducer(state, { type: 'delete-node', nodeId: node.id });
    expect(getActivePage(next.project).document.rigs?.[0].pathSkinBindings).toBeUndefined();
    expect(getActivePage(next.project).document.nodes).toHaveLength(0);
  });
});
