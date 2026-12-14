import { describe, expect, it } from 'vitest';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationStateMachine,
  type ComponentDefinition,
  type DesignNode,
  type FolioDocument,
  type PathNode,
  type RigBone,
  type RigDefinition,
} from '../src/core/document/types';
import { createBlankProject, createFrameNode } from '../src/core/document/factory';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../src/core/transform';
import {
  createStateMachineRuntimeState,
  evaluateStateMachineOnComponentInstance,
  evaluateStateMachineOnDocument,
} from '../src/engines/animation';
import { bindPathPointsToRig } from '../src/engines/rig';

const NOW = '2026-12-15T00:00:00.000Z';

function makePathNode(): PathNode {
  return {
    id: 'path-character',
    type: 'path',
    name: 'Character Body',
    x: 12,
    y: 18,
    width: 120,
    height: 120,
    rotation: -7,
    scaleX: 0.9,
    scaleY: 1.1,
    visible: true,
    opacity: 1,
    locked: false,
    parentId: 'frame-character',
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

function makeRig(rootAnchor: { x: number; y: number }): RigDefinition {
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
    rootAnchor,
    bones: [root],
    bindings: [],
  };
}

function makeScene() {
  const frame = {
    ...createFrameNode(30, 20, 320, 240, { name: 'Character Frame' }),
    id: 'frame-character',
    rotation: 18,
    scaleX: 1.4,
    scaleY: 0.8,
  };
  const node = makePathNode();
  const hierarchy = new Map<string, DesignNode>([[frame.id, frame], [node.id, node]]);
  const nodeWorld = computeNodeWorldMatrix(node, hierarchy);
  const rootAnchor = applyMatrixToPoint(nodeWorld, { x: node.x + 50, y: node.y + 40 });
  const authored = bindPathPointsToRig(makeRig(rootAnchor), node, node.points.map((point) => ({
    pointId: point.id,
    influences: [{ boneId: 'bone-root', weight: 1 }],
  })), { bindingId: 'skin-character', now: NOW });
  if (!authored.ok) throw new Error(authored.reason ?? 'Could not bind test PathNode.');
  const blank = createBlankProject('State Machine Path Skinning M2.1');
  const document: FolioDocument = {
    ...blank.pages[0].document,
    nodes: [frame, node],
    rigs: [authored.rig],
  };
  return { document, frame, node, rig: authored.rig };
}

function makeMachine(
  pageId: string,
  rigId: string,
  allowedBoneIds: string[],
  id = 'machine-character',
): AnimationStateMachine {
  return {
    id,
    name: 'Character Motion',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId,
    enabled: true,
    defaultStateId: 'state-rest',
    exitBehavior: 'hold-last-pose',
    layer: { weight: 1, boneMask: { [rigId]: allowedBoneIds } },
    parameters: [],
    states: [{
      id: 'state-rest',
      name: 'Rest',
      clipId: null,
      speed: 1,
      playbackMode: 'hold',
    }],
    transitions: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function findPath(document: FolioDocument): PathNode {
  const node = document.nodes.find((candidate) => candidate.id === 'path-character');
  if (!node || node.type !== 'path') throw new Error('Evaluated PathNode is missing.');
  return node;
}

function worldAnchor(document: FolioDocument, node: PathNode, pointId: string) {
  const anchor = node.points.find((candidate) => candidate.id === pointId);
  if (!anchor) throw new Error('Missing PathNode anchor: ' + pointId);
  const nodesById = new Map<string, DesignNode>(document.nodes.map((candidate) => [candidate.id, candidate] as const));
  const worldMatrix = computeNodeWorldMatrix(node, nodesById);
  return applyMatrixToPoint(worldMatrix, { x: node.x + anchor.x, y: node.y + anchor.y });
}

function expectQuarterTurn(
  document: FolioDocument,
  originalDocument: FolioDocument,
  originalNode: PathNode,
) {
  const origin = worldAnchor(originalDocument, originalNode, 'body-top-left');
  const before = worldAnchor(originalDocument, originalNode, 'body-top-right');
  const actual = worldAnchor(document, findPath(document), 'body-top-right');
  const expected = {
    x: origin.x - (before.y - origin.y),
    y: origin.y + (before.x - origin.x),
  };
  expect(actual.x).toBeCloseTo(expected.x, 4);
  expect(actual.y).toBeCloseTo(expected.y, 4);
}

describe('Unified Motion Pipeline — Path Skinning M2.1 State Machine coverage', () => {
  it('skins a nested transformed PathNode in the empty-state branch and respects Bone Mask', () => {
    const { document, node, rig } = makeScene();
    const inputs = {
      interactiveRigPoses: {
        [rig.id]: { 'bone-root': { rotationDeg: 90 } },
      },
    };
    const enabledMachine = makeMachine('page-main', rig.id, ['bone-root']);
    const enabled = evaluateStateMachineOnDocument(
      document,
      undefined,
      enabledMachine,
      createStateMachineRuntimeState(enabledMachine),
      0,
      undefined,
      inputs,
    );

    expectQuarterTurn(enabled.document, document, node);
    expect(enabled.pathSkinningDiagnostics).toEqual([]);
    expect(document.nodes[1]).toBe(node);
    expect(node.points[1]).toEqual({ id: 'body-top-right', x: 110, y: 40, pointType: 'corner' });

    const maskedMachine = makeMachine('page-main', rig.id, []);
    const masked = evaluateStateMachineOnDocument(
      document,
      undefined,
      maskedMachine,
      createStateMachineRuntimeState(maskedMachine),
      0,
      undefined,
      inputs,
    );
    const maskedPath = findPath(masked.document);
    expect(maskedPath.points).toEqual(node.points);
    expect(masked.pathSkinningDiagnostics).toEqual([]);
  });

  it('skins Component Instance state-machine output without mutating the component master', () => {
    const { document, node, rig } = makeScene();
    const component: ComponentDefinition = {
      id: 'component-character',
      name: 'Character',
      document,
      animations: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
    const machine = makeMachine('component-master', rig.id, ['bone-root'], 'machine-component-character');
    const result = evaluateStateMachineOnComponentInstance(
      component,
      'instance-character-1',
      machine,
      createStateMachineRuntimeState(machine),
      0,
      undefined,
      {
        interactiveRigPoses: {
          [rig.id]: { 'bone-root': { rotationDeg: 90 } },
        },
      },
    );

    expectQuarterTurn(result.document, document, node);
    expect(result.instancePath).toBe('instance-character-1');
    expect(result.pathSkinningDiagnostics).toEqual([]);
    expect(component.document.nodes[1]).toBe(node);
    expect(node.points[1]).toEqual({ id: 'body-top-right', x: 110, y: 40, pointType: 'corner' });
  });
});
