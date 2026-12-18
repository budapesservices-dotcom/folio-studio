import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, FolioDocument, PathNode, RigBone, RigDefinition } from '../src/core/document/types';
import { createBlankProject } from '../src/core/document/factory';
import { applyAnimatedPosesToDocument, evaluateComponentInstanceWithRigsAtTime, evaluateDocumentWithRigsAtTime } from '../src/engines/animation';
import { applyRigPathSkinningToDocument, bindPathPointsToRig, createPathSkinningRuntimeWorkspace, evaluateDocumentRigsFk } from '../src/engines/rig';

function makePathNode(): PathNode {
  return {
    id: 'path-character',
    type: 'path',
    name: 'Character Body',
    x: 0,
    y: 0,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'body-top-left', x: 50, y: 40, pointType: 'corner' },
      { id: 'body-top-right', x: 110, y: 40, pointType: 'corner' },
      { id: 'body-bottom-right', x: 110, y: 100, pointType: 'corner' },
      { id: 'body-bottom-left', x: 50, y: 100, pointType: 'corner' },
    ],
    closed: true,
    style: { fill: '#ffffff', stroke: '#111111', strokeWidth: 2 },
  };
}

function makeRig(): RigDefinition {
  const root: RigBone = {
    id: 'bone-root',
    name: 'Root',
    parentBoneId: null,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
    joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
    capabilities: { rigid: true },
  };
  return {
    id: 'rig-character',
    name: 'Character Rig',
    schemaVersion: 1,
    rootBoneId: root.id,
    rootAnchor: { x: 50, y: 40 },
    bones: [root],
    bindings: [],
  };
}

function makeDocument() {
  const node = makePathNode();
  const authored = bindPathPointsToRig(
    makeRig(),
    node,
    node.points.map((point) => ({
      pointId: point.id,
      influences: [{ boneId: 'bone-root', weight: 1 }],
    })),
    { bindingId: 'skin-character', now: '2026-12-15T00:00:00.000Z' },
  );
  if (!authored.ok) throw new Error(authored.reason ?? 'Could not bind test path.');
  const blank = createBlankProject('M2 Path Skin Integration');
  const document: FolioDocument = {
    ...blank.pages[0].document,
    nodes: [node],
    rigs: [authored.rig],
  };
  return { node, rig: authored.rig, document };
}

function point(node: PathNode, id: string) {
  const found = node.points.find((entry) => entry.id === id);
  if (!found) throw new Error('Missing test anchor: ' + id);
  return found;
}

describe('Unified Motion Pipeline — Path Skinning M2', () => {
  it('applies FK vector deformation to the final page document without mutating canonical .flop geometry', () => {
    const { document, node } = makeDocument();
    const result = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      0,
      { 'rig-character': { 'bone-root': { rotationDeg: 90 } } },
    );
    const evaluatedPath = result.document.nodes[0] as PathNode;

    expect(point(evaluatedPath, 'body-top-right').x).toBeCloseTo(50, 5);
    expect(point(evaluatedPath, 'body-top-right').y).toBeCloseTo(100, 5);
    expect(point(node, 'body-top-right')).toEqual({ id: 'body-top-right', x: 110, y: 40, pointType: 'corner' });
    expect(document.nodes[0]).toBe(node);
    expect(result.pathSkinningDiagnostics).toEqual([]);
  });

  it('weights FK deformation by MotionPoseLayer.weight', () => {
    const { document } = makeDocument();
    const full = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      0,
      { 'rig-character': { 'bone-root': { rotationDeg: 90 } } },
      { rigWeight: 1 },
    );
    const half = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      0,
      { 'rig-character': { 'bone-root': { rotationDeg: 90 } } },
      { rigWeight: 0.5 },
    );
    const fullPoint = point(full.document.nodes[0] as PathNode, 'body-top-right');
    const halfPoint = point(half.document.nodes[0] as PathNode, 'body-top-right');
    expect(fullPoint.x).toBeCloseTo(50, 5);
    expect(fullPoint.y).toBeCloseTo(100, 5);
    expect(halfPoint.x).toBeCloseTo(80, 5);
    expect(halfPoint.y).toBeCloseTo(70, 5);
  });

  it('runs after sampled Morph geometry so the skin uses the current transient anchor positions', () => {
    const { document, node } = makeDocument();
    const rigs = evaluateDocumentRigsFk(document, {
      'rig-character': { 'bone-root': { rotationDeg: 90 } },
    });
    const morphGeometry = {
      points: node.points.map((entry) => ({
        ...entry,
        x: entry.x + 10,
        y: entry.y + 5,
      })),
      closed: node.closed,
    };
    const morphed = applyAnimatedPosesToDocument(document, {
      [node.id]: { pathMorphGeometry: morphGeometry },
    });
    const result = applyRigPathSkinningToDocument(document, morphed, rigs.results);
    const evaluatedPath = result.document.nodes[0] as PathNode;

    // Morph first moves the top-right anchor to (120, 45); then the 90° root delta
    // rotates it around (50, 40), producing (45, 110) in FOLIO's +Y-down space.
    expect(point(evaluatedPath, 'body-top-right').x).toBeCloseTo(45, 5);
    expect(point(evaluatedPath, 'body-top-right').y).toBeCloseTo(110, 5);
    expect(point(morphed.nodes[0] as PathNode, 'body-top-right').x).toBe(120);
    expect(point(node, 'body-top-right').x).toBe(110);
    expect(result.diagnostics).toEqual([]);
  });

  it('integrates into Component Instance evaluation without leaking to the master document', () => {
    const { document, node } = makeDocument();
    const component: ComponentDefinition = {
      id: 'component-character',
      name: 'Character',
      document,
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    };
    const result = evaluateComponentInstanceWithRigsAtTime(
      component,
      'instance-character-1',
      0,
      { 'rig-character': { 'bone-root': { rotationDeg: 90 } } },
    );
    const evaluatedPath = result.document.nodes[0] as PathNode;

    expect(point(evaluatedPath, 'body-top-right').x).toBeCloseTo(50, 5);
    expect(point(evaluatedPath, 'body-top-right').y).toBeCloseTo(100, 5);
    expect(point(node, 'body-top-right').x).toBe(110);
    expect(result.instancePath).toBe('instance-character-1');
    expect(result.pathSkinningDiagnostics).toEqual([]);
  });


  it('reuses renderer lookup Maps across consecutive path-skinning frames', () => {
    const { document } = makeDocument();
    const rigs = evaluateDocumentRigsFk(document, {
      'rig-character': { 'bone-root': { rotationDeg: 45 } },
    });
    const workspace = createPathSkinningRuntimeWorkspace();
    const mapRefs = {
      source: workspace.sourceNodesById,
      evaluated: workspace.evaluatedNodesById,
      indices: workspace.evaluatedIndexById,
      rigs: workspace.rigResultsById,
    };

    const first = applyRigPathSkinningToDocument(document, document, rigs.results, workspace);
    const second = applyRigPathSkinningToDocument(document, document, rigs.results, workspace);

    expect(first.diagnostics).toEqual([]);
    expect(second.diagnostics).toEqual([]);
    expect(workspace.sourceNodesById).toBe(mapRefs.source);
    expect(workspace.evaluatedNodesById).toBe(mapRefs.evaluated);
    expect(workspace.evaluatedIndexById).toBe(mapRefs.indices);
    expect(workspace.rigResultsById).toBe(mapRefs.rigs);
    expect(point(first.document.nodes[0] as PathNode, 'body-top-right'))
      .toEqual(point(second.document.nodes[0] as PathNode, 'body-top-right'));
  });
  it('fails safely when sampled geometry changes its stable topology IDs', () => {
    const { document, node } = makeDocument();
    const rigs = evaluateDocumentRigsFk(document, {
      'rig-character': { 'bone-root': { rotationDeg: 90 } },
    });
    const changed: PathNode = {
      ...node,
      points: node.points.map((entry, index) => index === 0 ? { ...entry, id: 'different-point-id' } : entry),
    };
    const evaluatedDocument: FolioDocument = { ...document, nodes: [changed] };
    const result = applyRigPathSkinningToDocument(document, evaluatedDocument, rigs.results);

    expect(result.document).toBe(evaluatedDocument);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].code).toBe('PATH_TOPOLOGY_MISMATCH');
    expect(point(changed, 'different-point-id').x).toBe(50);
  });
});
