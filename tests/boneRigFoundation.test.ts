import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { buildComponentDefinitionFromNodes, createComponentInstance } from '../src/core/document/components';
import { migrateProjectToV2 } from '../src/core/document/migrations';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import { createDocumentAstView, type DocumentAddress } from '../src/core/document/ast';
import type {
  ComponentDefinition,
  DesignNode,
  FolioDocument,
  FolioProject,
  RigBone,
  RigDefinition,
  RigPoseMap,
} from '../src/core/document/types';
import {
  PHASE2A_ACTIVE_BONE_CAPABILITIES,
  PHASE2A_ROADMAP_BONE_CAPABILITIES,
  RIG_COORDINATE_CONVENTION,
  buildPreparedRig,
  createRigFkScratchBuffer,
  createRigidBoneBinding,
  evaluateComponentInstanceRigsFk,
  evaluateDocumentRigsFk,
  evaluatePreparedRigFkIntoBuffer,
  evaluateRigFk,
  getPreparedRig,
  scopeBoneId,
  sanitizeActiveBoneCapabilities,
  scopeNodeId,
  scopeRigId,
  validateRigHierarchy,
} from '../src/engines/rig';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  composeMotionPoseLayers,
  createAnimationClip,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentClipsAtTime,
  evaluateDocumentWithRigsAtTime,
  type MotionPoseLayer,
} from '../src/engines/animation';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { executeNativeCommand } from '../src/app/nativeCommandExecutor';
import { WORKSPACE_USER_CAPABILITIES } from '../src/app/mainCanvasCommandClient';
import type { NativeCommandContext, NativeCommandEnvelope, NativePermission } from '../src/core/commands/types';

let cmdSeq = 1;
function nextUuid(): string {
  const suffix = (cmdSeq++).toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

function makeBone(
  overrides: Partial<Omit<RigBone, 'restPose'>> & {
    id: string;
    length?: number;
    restPose?: Partial<RigBone['restPose']>;
  },
): RigBone {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    parentBoneId: overrides.parentBoneId ?? null,
    ...(overrides.attachRatio !== undefined ? { attachRatio: overrides.attachRatio } : {}),
    joint: overrides.joint ?? { type: 'hinge' },
    capabilities: overrides.capabilities ?? { rigid: true },
    restPose: {
      x: overrides.restPose?.x ?? 0,
      y: overrides.restPose?.y ?? 0,
      rotationDeg: overrides.restPose?.rotationDeg ?? 0,
      length: overrides.restPose?.length ?? overrides.length ?? 100,
      scaleX: overrides.restPose?.scaleX ?? 1,
      scaleY: overrides.restPose?.scaleY ?? 1,
    },
  };
}

function makeRig(
  overrides: Partial<RigDefinition> & {
    id: string;
    rootBoneId: string;
    bones: RigBone[];
  },
): RigDefinition {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    schemaVersion: 1,
    rootBoneId: overrides.rootBoneId,
    rootAnchor: overrides.rootAnchor ?? { x: 0, y: 0, pinned: false },
    bones: overrides.bones,
    bindings: overrides.bindings ?? [],
  };
}

function makeThreeBoneChainRig(id = 'rig-arm'): RigDefinition {
  const root = makeBone({
    id: 'bone-root',
    name: 'Shoulder',
    parentBoneId: null,
    length: 100,
    joint: { type: 'hinge', limits: { minRotationDeg: -90, maxRotationDeg: 90 } },
    capabilities: { rigid: true },
  });
  const mid = makeBone({
    id: 'bone-mid',
    name: 'Forearm',
    parentBoneId: 'bone-root',
    length: 80,
    joint: { type: 'hinge', limits: { minRotationDeg: -120, maxRotationDeg: 120 } },
    capabilities: { rigid: true },
  });
  const tip = makeBone({
    id: 'bone-tip',
    name: 'Hand',
    parentBoneId: 'bone-mid',
    length: 40,
    joint: { type: 'hinge' },
    capabilities: { rigid: true },
  });
  return makeRig({
    id,
    name: 'Arm Rig',
    rootBoneId: 'bone-root',
    rootAnchor: { x: 100, y: 200, pinned: false },
    bones: [root, mid, tip],
    bindings: [],
  });
}

function makeCommandEnvelope<TType extends string, TPayload>(
  workspace: 'main' | 'component',
  type: TType,
  target: NativeCommandEnvelope<TType, TPayload>['target'],
  payload: TPayload,
): NativeCommandEnvelope<TType, TPayload> {
  return {
    protocol: 'folio.native-command',
    protocolVersion: 1,
    commandId: nextUuid(),
    type,
    commandVersion: 1,
    issuedAt: new Date().toISOString(),
    source: {
      workspace,
      actor: { kind: 'user', actorId: `test-${workspace}-user` },
    },
    target,
    payload,
  };
}

function makeCommandContext(
  projectId: string,
  workspace: 'main' | 'component',
  capabilities: readonly NativePermission[] = WORKSPACE_USER_CAPABILITIES,
): NativeCommandContext {
  return {
    projectId,
    principal: { kind: 'user', id: `test-${workspace}-user` },
    capabilities,
    workspace,
  };
}

function getActivePageAddress(project: FolioProject): DocumentAddress {
  const page = project.pages.find((p) => p.id === project.activePageId) ?? project.pages[0];
  return {
    projectId: project.metadata.id,
    owner: { kind: 'page', id: page.id },
    documentId: page.document.id,
  };
}

function getComponentAddress(project: FolioProject, component: ComponentDefinition): DocumentAddress {
  return {
    projectId: project.metadata.id,
    owner: { kind: 'component', id: component.id },
    documentId: component.document.id,
  };
}

describe('FOLIO Phase 2A — Native Bone & Rig Engine Foundation', () => {
  describe('A. Bone hierarchy & canonical 2D FK propagation', () => {
    it('documents canonical 2D coordinate convention and evaluates 3-bone rest pose cleanly', () => {
      expect(RIG_COORDINATE_CONVENTION.axisX).toBe('right');
      expect(RIG_COORDINATE_CONVENTION.axisY).toBe('down');
      expect(RIG_COORDINATE_CONVENTION.angleUnit).toBe('degrees');
      expect(RIG_COORDINATE_CONVENTION.angleDirection).toBe('clockwise');
      expect(RIG_COORDINATE_CONVENTION.pivotLocation).toBe('bone-head');
      expect(RIG_COORDINATE_CONVENTION.boneLengthAxis).toBe('+x');
      expect(RIG_COORDINATE_CONVENTION.trsOrder).toBe('T*R*S');

      const rig = makeThreeBoneChainRig();
      const result = evaluateRigFk(rig, {});
      expect(result.valid).toBe(true);
      expect(result.diagnostics).toEqual([]);
      expect(result.boneOrder).toEqual(['bone-root', 'bone-mid', 'bone-tip']);

      expect(result.bonesById['bone-root'].headX).toBeCloseTo(100, 4);
      expect(result.bonesById['bone-root'].headY).toBeCloseTo(200, 4);
      expect(result.bonesById['bone-root'].tailX).toBeCloseTo(200, 4);
      expect(result.bonesById['bone-root'].tailY).toBeCloseTo(200, 4);

      expect(result.bonesById['bone-mid'].headX).toBeCloseTo(200, 4);
      expect(result.bonesById['bone-mid'].tailX).toBeCloseTo(280, 4);

      expect(result.bonesById['bone-tip'].headX).toBeCloseTo(280, 4);
      expect(result.bonesById['bone-tip'].tailX).toBeCloseTo(320, 4);
      expect(result.bonesById['bone-tip'].tailY).toBeCloseTo(200, 4);
    });

    it('propagates parent rotation down to child and grandchild deterministically', () => {
      const rig = makeThreeBoneChainRig();
      const result = evaluateRigFk(rig, {
        'bone-root': { rotationDeg: 90 },
        'bone-mid': { rotationDeg: -90 },
      });

      // Root rotates +90deg CW (+X -> +Y): head (100, 200), tail (100, 300)
      expect(result.bonesById['bone-root'].tailX).toBeCloseTo(100, 3);
      expect(result.bonesById['bone-root'].tailY).toBeCloseTo(300, 3);
      expect(result.bonesById['bone-root'].worldRotationDeg).toBeCloseTo(90, 3);

      // Mid rotates -90deg relative to root -> worldRotation 0deg (+X): head (100, 300), tail (180, 300)
      expect(result.bonesById['bone-mid'].headX).toBeCloseTo(100, 3);
      expect(result.bonesById['bone-mid'].headY).toBeCloseTo(300, 3);
      expect(result.bonesById['bone-mid'].tailX).toBeCloseTo(180, 3);
      expect(result.bonesById['bone-mid'].tailY).toBeCloseTo(300, 3);
      expect(result.bonesById['bone-mid'].worldRotationDeg).toBeCloseTo(0, 3);

      // Tip inherits mid orientation (0deg): head (180, 300), tail (220, 300)
      expect(result.bonesById['bone-tip'].headX).toBeCloseTo(180, 3);
      expect(result.bonesById['bone-tip'].headY).toBeCloseTo(300, 3);
      expect(result.bonesById['bone-tip'].tailX).toBeCloseTo(220, 3);
      expect(result.bonesById['bone-tip'].tailY).toBeCloseTo(300, 3);
    });

    it('supports branching via attachRatio and sorts out-of-order bones in PreparedRig', () => {
      const root = makeBone({ id: 'spine', length: 100, parentBoneId: null });
      const leftBranch = makeBone({ id: 'left-arm', length: 50, parentBoneId: 'spine', attachRatio: 0.5 });
      const rightBranch = makeBone({ id: 'right-arm', length: 60, parentBoneId: 'spine', attachRatio: 1 });
      const rig = makeRig({
        id: 'rig-branch',
        name: 'Branch Rig',
        rootBoneId: 'spine',
        rootAnchor: { x: 0, y: 0 },
        // Intentionally reversed order: children before parent
        bones: [rightBranch, leftBranch, root],
      });

      const prepared = getPreparedRig(rig);
      expect(prepared.valid).toBe(true);
      expect(prepared.orderedBoneIds[0]).toBe('spine');

      const res = evaluateRigFk(rig, { spine: { rotationDeg: 90 } });
      expect(res.bonesById['left-arm'].headX).toBeCloseTo(0, 3);
      expect(res.bonesById['left-arm'].headY).toBeCloseTo(50, 3);
      expect(res.bonesById['right-arm'].headX).toBeCloseTo(0, 3);
      expect(res.bonesById['right-arm'].headY).toBeCloseTo(100, 3);
    });
  });

  describe('B. Joint types (fixed, hinge, slider, free) & separate rootAnchor', () => {
    it('fixed joint ignores local translation and rotation while inheriting parent transform', () => {
      const rig = makeRig({
        id: 'rig-fixed',
        name: 'Fixed Test',
        rootBoneId: 'root',
        rootAnchor: { x: 10, y: 20 },
        bones: [
          makeBone({ id: 'root', parentBoneId: null, length: 50, joint: { type: 'hinge' } }),
          makeBone({ id: 'fixed-child', parentBoneId: 'root', length: 40, joint: { type: 'fixed' } }),
        ],
      });

      const res = evaluateRigFk(rig, {
        root: { rotationDeg: 90 },
        'fixed-child': { translateX: 99, translateY: -88, rotationDeg: 45 },
      });

      const child = res.bonesById['fixed-child'];
      expect(child.clampedLocalPose.translateX).toBe(0);
      expect(child.clampedLocalPose.translateY).toBe(0);
      expect(child.clampedLocalPose.rotationDeg).toBe(0);
      expect(child.headX).toBeCloseTo(10, 3);
      expect(child.headY).toBeCloseTo(70, 3);
      expect(child.tailX).toBeCloseTo(10, 3);
      expect(child.tailY).toBeCloseTo(110, 3);
      expect(child.worldRotationDeg).toBeCloseTo(90, 3);
    });

    it('hinge joint allows rotation only and clamps minRotationDeg/maxRotationDeg', () => {
      const rig = makeRig({
        id: 'rig-hinge',
        name: 'Hinge Test',
        rootBoneId: 'root',
        bones: [
          makeBone({
            id: 'root',
            parentBoneId: null,
            length: 100,
            joint: { type: 'hinge', limits: { minRotationDeg: -30, maxRotationDeg: 45 } },
          }),
        ],
      });

      const high = evaluateRigFk(rig, {
        root: { translateX: 50, translateY: 50, rotationDeg: 120 },
      });
      expect(high.bonesById.root.clampedLocalPose.translateX).toBe(0);
      expect(high.bonesById.root.clampedLocalPose.translateY).toBe(0);
      expect(high.bonesById.root.clampedLocalPose.rotationDeg).toBe(45);
      expect(high.bonesById.root.headX).toBe(0);
      expect(high.bonesById.root.headY).toBe(0);
      expect(high.bonesById.root.worldRotationDeg).toBeCloseTo(45, 3);

      const low = evaluateRigFk(rig, { root: { rotationDeg: -100 } });
      expect(low.bonesById.root.clampedLocalPose.rotationDeg).toBe(-30);
    });

    it('slider joint translates along normalized sliderAxis within minTranslate/maxTranslate and ignores rotation', () => {
      const rig = makeRig({
        id: 'rig-slider',
        name: 'Slider Test',
        rootBoneId: 'root',
        bones: [
          makeBone({
            id: 'root',
            parentBoneId: null,
            length: 50,
            joint: {
              type: 'slider',
              sliderAxis: { x: 3, y: 4 }, // normalizes to (0.6, 0.8)
              limits: { minTranslate: -20, maxTranslate: 100 },
            },
          }),
        ],
      });

      // Input (120, 160) projects to 200 -> clamped to 100 -> (60, 80)
      const atMax = evaluateRigFk(rig, {
        root: { translateX: 120, translateY: 160, rotationDeg: 75 },
      });
      expect(atMax.bonesById.root.clampedLocalPose.rotationDeg).toBe(0);
      expect(atMax.bonesById.root.clampedLocalPose.translateX).toBeCloseTo(60, 3);
      expect(atMax.bonesById.root.clampedLocalPose.translateY).toBeCloseTo(80, 3);
      expect(atMax.bonesById.root.headX).toBeCloseTo(60, 3);
      expect(atMax.bonesById.root.headY).toBeCloseTo(80, 3);
      expect(atMax.bonesById.root.worldRotationDeg).toBe(0);

      const atMin = evaluateRigFk(rig, {
        root: { slide: -50, rotationDeg: 45 },
      });
      expect(atMin.bonesById.root.clampedLocalPose.rotationDeg).toBe(0);
      expect(atMin.bonesById.root.headX).toBeCloseTo(-12, 3);
      expect(atMin.bonesById.root.headY).toBeCloseTo(-16, 3);
    });

    it('free joint allows translation + rotation and clamps all axes, while rootAnchor.pinned locks root translation separately', () => {
      const freeRig = makeRig({
        id: 'rig-free',
        name: 'Free Test',
        rootBoneId: 'root',
        rootAnchor: { x: 100, y: 50, pinned: false },
        bones: [
          makeBone({
            id: 'root',
            parentBoneId: null,
            length: 60,
            joint: {
              type: 'free',
              limits: {
                minTranslateX: -25,
                maxTranslateX: 25,
                minTranslateY: -10,
                maxTranslateY: 30,
                minRotationDeg: -45,
                maxRotationDeg: 45,
              },
            },
          }),
        ],
      });

      const unpinned = evaluateRigFk(freeRig, {
        root: { translateX: 80, translateY: -40, rotationDeg: 90 },
      });
      expect(unpinned.bonesById.root.headX).toBeCloseTo(125, 3);
      expect(unpinned.bonesById.root.headY).toBeCloseTo(40, 3);
      expect(unpinned.bonesById.root.worldRotationDeg).toBeCloseTo(45, 3);

      const pinnedRig: RigDefinition = {
        ...freeRig,
        rootAnchor: { x: 100, y: 50, pinned: true },
      };
      const pinned = evaluateRigFk(pinnedRig, {
        root: { translateX: 80, translateY: -40, rotationDeg: 30 },
      });
      // rootAnchor.pinned blocks root translation while still permitting free joint rotation
      expect(pinned.bonesById.root.headX).toBeCloseTo(100, 3);
      expect(pinned.bonesById.root.headY).toBeCloseTo(50, 3);
      expect(pinned.bonesById.root.worldRotationDeg).toBeCloseTo(30, 3);
    });
  });

  describe('C. Composable bone capabilities (active Phase 2A vs roadmap-only)', () => {
    it('exports explicit active vs roadmap capability constants', () => {
      expect(PHASE2A_ACTIVE_BONE_CAPABILITIES).toEqual(['anchor', 'rigid', 'stretch', 'squashStretch']);
      expect(PHASE2A_ROADMAP_BONE_CAPABILITIES).toEqual(['segmentedChain']);
    });

    it('preserves and bounds elastic spring settings through partial authoring updates', () => {
      const existing = {
        rigid: true,
        elasticSpring: true,
        elasticSpringSettings: {
          mass: 2,
          stiffness: 240,
          damping: 18,
          gravityY: 120,
          rotation: true,
          translation: false,
        },
      };
      const updated = sanitizeActiveBoneCapabilities(
        { elasticSpringSettings: { stiffness: 9000, gravityY: -3000 } },
        existing,
      );

      expect(updated.elasticSpring).toBe(true);
      expect(updated.elasticSpringSettings).toEqual({
        mass: 2,
        stiffness: 5000,
        damping: 18,
        gravityY: -2000,
        rotation: true,
        translation: false,
      });
      expect(updated.rigid).toBe(true);
      expect(updated.segmentedChain).toBeUndefined();
    });

    it('rigid locks bone stretch to 1 even if stretch flag is also set', () => {
      const rig = makeRig({
        id: 'rig-rigid',
        name: 'Rigid Test',
        rootBoneId: 'b1',
        bones: [
          makeBone({
            id: 'b1',
            parentBoneId: null,
            length: 100,
            capabilities: { rigid: true, stretch: true },
          }),
        ],
      });
      const res = evaluateRigFk(rig, { b1: { stretch: 2.0 } });
      expect(res.bonesById.b1.effectiveLength).toBeCloseTo(100, 4);
      expect(res.bonesById.b1.effectiveScaleX).toBeCloseTo(1, 4);
      expect(res.bonesById.b1.tailX).toBeCloseTo(100, 4);
    });

    it('stretch scales bone length within minStretch/maxStretch and shifts child head cleanly', () => {
      const rig = makeRig({
        id: 'rig-stretch',
        name: 'Stretch Test',
        rootBoneId: 'b1',
        bones: [
          makeBone({
            id: 'b1',
            parentBoneId: null,
            length: 100,
            joint: { type: 'hinge', limits: { minStretch: 0.5, maxStretch: 1.5 } },
            capabilities: { rigid: false, stretch: true },
          }),
          makeBone({
            id: 'b2',
            parentBoneId: 'b1',
            length: 50,
            capabilities: { rigid: true },
          }),
        ],
      });

      const res = evaluateRigFk(rig, { b1: { stretch: 2.2 } });
      expect(res.bonesById.b1.clampedLocalPose.stretch).toBeCloseTo(1.5, 4);
      expect(res.bonesById.b1.effectiveLength).toBeCloseTo(150, 4);
      expect(res.bonesById.b1.tailX).toBeCloseTo(150, 4);
      expect(res.bonesById.b2.headX).toBeCloseTo(150, 4);
      expect(res.bonesById.b2.tailX).toBeCloseTo(200, 4);
    });

    it('squashStretch preserves 2D area without shearing children and composes cleanly with anchor', () => {
      const rig = makeRig({
        id: 'rig-squash',
        name: 'Squash & Anchor Test',
        rootBoneId: 'b1',
        rootAnchor: { x: 50, y: 50 },
        bones: [
          makeBone({
            id: 'b1',
            parentBoneId: null,
            length: 100,
            joint: { type: 'free', limits: { minStretch: 0.5, maxStretch: 2.5 } },
            capabilities: { anchor: true, rigid: false, stretch: true, squashStretch: true },
          }),
          makeBone({
            id: 'b2',
            parentBoneId: 'b1',
            length: 40,
            joint: { type: 'hinge' },
            capabilities: { rigid: true },
          }),
        ],
      });

      const res = evaluateRigFk(rig, {
        b1: { translateX: 99, translateY: -77, rotationDeg: 0, stretch: 2, squashStrength: 1 },
        b2: { rotationDeg: 90 },
      });

      const b1 = res.bonesById.b1;
      // anchor blocks local translation while allowing stretch + squashStretch
      expect(b1.headX).toBeCloseTo(50, 4);
      expect(b1.headY).toBeCloseTo(50, 4);
      expect(b1.effectiveScaleX).toBeCloseTo(2, 4);
      expect(b1.effectiveScaleY).toBeCloseTo(0.5, 4);
      expect(b1.effectiveScaleX * b1.effectiveScaleY).toBeCloseTo(1, 5);
      expect(b1.tailX).toBeCloseTo(250, 4);

      // Child attaches at stretched tip (250, 50) with orthonormal scale (1, 1) — zero shear!
      const b2 = res.bonesById.b2;
      expect(b2.headX).toBeCloseTo(250, 4);
      expect(b2.headY).toBeCloseTo(50, 4);
      expect(b2.effectiveScaleX).toBeCloseTo(1, 4);
      expect(b2.effectiveScaleY).toBeCloseTo(1, 4);
      expect(b2.tailX).toBeCloseTo(250, 4);
      expect(b2.tailY).toBeCloseTo(90, 4);
    });

    it('keeps only segmentedChain roadmap-only while elasticSpring is available to the secondary runtime', () => {
      const rig = makeRig({
        id: 'rig-roadmap',
        name: 'Roadmap Capability Test',
        rootBoneId: 'b1',
        bones: [
          makeBone({
            id: 'b1',
            parentBoneId: null,
            length: 80,
            capabilities: { rigid: true, elasticSpring: true, segmentedChain: true },
          }),
        ],
      });
      const res = evaluateRigFk(rig, {});
      expect(res.valid).toBe(true);
      const roadmapCodes = res.diagnostics.filter((d) => d.code === 'ROADMAP_CAPABILITY_INACTIVE');
      expect(roadmapCodes.length).toBe(1);
      expect(roadmapCodes.every((d) => d.severity === 'info')).toBe(true);
      expect(res.bonesById.b1.activeCapabilities.elasticSpring).toBeUndefined();
      expect(res.bonesById.b1.activeCapabilities.segmentedChain).toBeUndefined();
      expect(roadmapCodes[0].message).toContain('segmentedChain');
    });
  });

  describe('D. Rigid DesignNode binding & zero double-transform', () => {
    it('preserves exact initial position & rotation at rest pose and follows bone transform cleanly', () => {
      const baseRig = makeThreeBoneChainRig();
      const armNode: DesignNode = {
        ...createRectNode(0),
        id: 'node-upper-arm',
        x: 110,
        y: 185,
        width: 80,
        height: 30,
        rotation: 15,
      };
      const handNode: DesignNode = {
        ...createRectNode(1),
        id: 'node-hand',
        x: 280,
        y: 190,
        width: 40,
        height: 20,
        rotation: -5,
      };
      const badgeNode: DesignNode = {
        ...createRectNode(2),
        id: 'node-badge',
        x: 130,
        y: 190,
        width: 16,
        height: 16,
        rotation: 0,
      };

      const bindArm = createRigidBoneBinding(baseRig, 'bone-root', armNode, { id: 'bind-1' });
      const bindBadge = createRigidBoneBinding(baseRig, 'bone-root', badgeNode, { id: 'bind-2' });
      const bindHand = createRigidBoneBinding(baseRig, 'bone-tip', handNode, { id: 'bind-3' });

      const rig: RigDefinition = {
        ...baseRig,
        bindings: [bindArm, bindBadge, bindHand],
      };

      const nodes = [armNode, badgeNode, handNode];
      const beforeSnapshot = JSON.stringify({ nodes, rig });

      // At rest pose, every bound node stays at its exact original position & rotation!
      const restEval = evaluateRigFk(rig, {}, { nodes });
      expect(restEval.boundNodePoses['node-upper-arm'].x).toBeCloseTo(armNode.x, 2);
      expect(restEval.boundNodePoses['node-upper-arm'].y).toBeCloseTo(armNode.y, 2);
      expect(restEval.boundNodePoses['node-upper-arm'].rotation).toBeCloseTo(armNode.rotation, 2);
      expect(restEval.boundNodePoses['node-hand'].x).toBeCloseTo(handNode.x, 2);
      expect(restEval.boundNodePoses['node-hand'].y).toBeCloseTo(handNode.y, 2);
      expect(restEval.boundNodePoses['node-hand'].rotation).toBeCloseTo(handNode.rotation, 2);
      expect(restEval.boundNodePoses['node-badge'].x).toBeCloseTo(badgeNode.x, 2);
      expect(restEval.boundNodePoses['node-badge'].y).toBeCloseTo(badgeNode.y, 2);

      // Rotate shoulder +90deg CW around rootAnchor (100, 200):
      // armNode center was (150, 200) -> (+50, 0) from (100, 200) -> rotates to (100, 250) -> top-left (60, 235), rot 105deg
      const posedEval = evaluateRigFk(rig, { 'bone-root': { rotationDeg: 90 } }, { nodes });
      expect(posedEval.boundNodePoses['node-upper-arm'].x).toBeCloseTo(60, 2);
      expect(posedEval.boundNodePoses['node-upper-arm'].y).toBeCloseTo(235, 2);
      expect(posedEval.boundNodePoses['node-upper-arm'].rotation).toBeCloseTo(105, 2);

      // Hand center was (300, 200) -> (+200, 0) from (100, 200) -> rotates to (100, 400) -> top-left (80, 390), rot 85deg
      expect(posedEval.boundNodePoses['node-hand'].x).toBeCloseTo(80, 2);
      expect(posedEval.boundNodePoses['node-hand'].y).toBeCloseTo(390, 2);
      expect(posedEval.boundNodePoses['node-hand'].rotation).toBeCloseTo(85, 2);

      // Multiple nodes on bone-root both follow bone-root
      expect(posedEval.boundNodePoses['node-badge'].rotation).toBeCloseTo(90, 2);

      // Base AST is strictly never mutated
      expect(JSON.stringify({ nodes, rig })).toBe(beforeSnapshot);
    });

    it('applies zero double-transform for bound parent + bound child AND propagates once to unbound child', () => {
      const project = createInitialProject('Double Transform Check');
      const doc = project.pages[0].document;

      const parentNode: DesignNode = {
        ...createRectNode(0),
        id: 'parent-box',
        x: 100,
        y: 100,
        width: 80,
        height: 40,
        rotation: 0,
      };
      const boundChildNode: DesignNode = {
        ...createRectNode(1),
        id: 'bound-child',
        parentId: 'parent-box',
        x: 180,
        y: 110,
        width: 40,
        height: 20,
        rotation: 0,
      };
      const unboundChildNode: DesignNode = {
        ...createRectNode(2),
        id: 'unbound-child',
        parentId: 'parent-box',
        x: 120,
        y: 110,
        width: 20,
        height: 20,
        rotation: 0,
      };

      const rigBase = makeRig({
        id: 'rig-hier',
        name: 'Hierarchy Rig',
        rootBoneId: 'b-parent',
        rootAnchor: { x: 100, y: 120 },
        bones: [
          makeBone({ id: 'b-parent', parentBoneId: null, length: 80, joint: { type: 'free' }, capabilities: { rigid: true } }),
          makeBone({ id: 'b-child', parentBoneId: 'b-parent', length: 40, joint: { type: 'hinge' }, capabilities: { rigid: true } }),
        ],
      });

      const bindParent = createRigidBoneBinding(rigBase, 'b-parent', parentNode, { id: 'bp' });
      const bindChild = createRigidBoneBinding(rigBase, 'b-child', boundChildNode, { id: 'bc' });

      const riggedDoc: FolioDocument = {
        ...doc,
        nodes: [parentNode, boundChildNode, unboundChildNode],
        rigs: [{ ...rigBase, bindings: [bindParent, bindChild] }],
      };

      // Translate root bone by (+50, +30)
      const evaluated = evaluateDocumentWithRigsAtTime(riggedDoc, [], 0, {
        'rig-hier': { 'b-parent': { translateX: 50, translateY: 30 } },
      });

      const outParent = evaluated.document.nodes.find((n) => n.id === 'parent-box')!;
      const outBoundChild = evaluated.document.nodes.find((n) => n.id === 'bound-child')!;
      const outUnboundChild = evaluated.document.nodes.find((n) => n.id === 'unbound-child')!;

      // Parent moved by (+50, +30)
      expect(outParent.x).toBeCloseTo(150, 2);
      expect(outParent.y).toBeCloseTo(130, 2);

      // Bound child moved by (+50, +30) ONCE — NOT (+100, +60)!
      expect(outBoundChild.x).toBeCloseTo(230, 2);
      expect(outBoundChild.y).toBeCloseTo(140, 2);

      // Unbound child of bound parent inherited (+50, +30) ONCE!
      expect(outUnboundChild.x).toBeCloseTo(170, 2);
      expect(outUnboundChild.y).toBeCloseTo(140, 2);
    });
  });

  describe('E. Persistence (.flop v2), Native Commands, Workspace Isolation & Undo/Redo', () => {
    it('round-trips page and component rigs through .flop v2 JSON without format version bump and loads legacy projects cleanly', () => {
      const project = createInitialProject('Rig Persistence');
      const rect = { ...createRectNode(0), id: 'hero-rect', x: 100, y: 100, width: 80, height: 40, rotation: 0 };
      const pageRigBase = makeThreeBoneChainRig('rig-page-1');
      const pageBinding = createRigidBoneBinding(pageRigBase, 'bone-root', rect, { id: 'b-page' });
      const pageRig: RigDefinition = { ...pageRigBase, bindings: [pageBinding] };

      const compRect = { ...createRectNode(1), id: 'comp-rect', x: 0, y: 0, width: 60, height: 30, rotation: 0 };
      const compBase = buildComponentDefinitionFromNodes([compRect], [compRect.id], 'Rigged Widget')!;
      const compRigBase = makeThreeBoneChainRig('rig-comp-1');
      const compBinding = createRigidBoneBinding(compRigBase, 'bone-mid', compBase.document.nodes[0], { id: 'b-comp' });
      const component: ComponentDefinition = {
        ...compBase,
        document: {
          ...compBase.document,
          rigs: [{ ...compRigBase, bindings: [compBinding] }],
        },
      };

      const enriched: FolioProject = {
        ...project,
        pages: [{
          ...project.pages[0],
          document: {
            ...project.pages[0].document,
            nodes: [rect],
            rigs: [pageRig],
          },
        }],
        components: [component],
      };

      const flopJson = serializeProjectToFlopJson(enriched);
      const parsed = parseProjectJsonSafe(flopJson);
      const loaded = migrateProjectToV2(parsed);

      expect(loaded.formatVersion).toBe(2);
      expect(loaded.pages[0].document.rigs).toHaveLength(1);
      expect(loaded.pages[0].document.rigs?.[0].id).toBe('rig-page-1');
      expect(loaded.pages[0].document.rigs?.[0].bindings[0].targetNodeId).toBe('hero-rect');
      expect(loaded.components[0].document.rigs).toHaveLength(1);
      expect(loaded.components[0].document.rigs?.[0].id).toBe('rig-comp-1');

      // Legacy .flop v2 project without rigs field loads without error
      const legacy = createInitialProject('Legacy No Rigs');
      const legacyJson = serializeProjectToFlopJson(legacy);
      const legacyLoaded = migrateProjectToV2(parseProjectJsonSafe(legacyJson));
      expect(legacyLoaded.pages[0].document.rigs).toBeUndefined();
      expect(evaluateDocumentRigsFk(legacyLoaded.pages[0].document).results).toEqual([]);
    });

    it('executes rig.create, rig.update (with coalesceKey), rig.delete via Native Command Engine with Undo/Redo & node cleanup', () => {
      const baseProject = createInitialProject('Rig Commands');
      const rect = { ...createRectNode(0), id: 'rect-1', x: 100, y: 200, width: 60, height: 30, rotation: 0 };
      const initialProject: FolioProject = {
        ...baseProject,
        pages: [{
          ...baseProject.pages[0],
          document: { ...baseProject.pages[0].document, nodes: [rect] },
        }],
      };

      const store = createCanonicalEditorStore(createEditorState(initialProject), { workspace: 'main' });
      const pageAddr = getActivePageAddress(initialProject);
      const ctx = makeCommandContext(initialProject.metadata.id, 'main');

      const rigBase = makeThreeBoneChainRig('rig-cmd-1');
      const binding = createRigidBoneBinding(rigBase, 'bone-root', rect, { id: 'bind-r1' });
      const rig1: RigDefinition = { ...rigBase, bindings: [binding] };

      // 1. Permission denied when missing rig.update
      const denied = executeNativeCommand(
        store,
        makeCommandEnvelope('main', 'rig.create', { kind: 'document', address: pageAddr }, { rig: rig1 }),
        makeCommandContext(initialProject.metadata.id, 'main', ['node.update']),
      );
      expect(denied.status).toBe('rejected');
      expect(denied.code).toBe('PERMISSION_DENIED');

      // 2. Reject invalid binding targetNodeId
      const badRefRig: RigDefinition = {
        ...rigBase,
        bindings: [{ ...binding, targetNodeId: 'nonexistent-node' }],
      };
      const badRef = executeNativeCommand(
        store,
        makeCommandEnvelope('main', 'rig.create', { kind: 'document', address: pageAddr }, { rig: badRefRig }),
        ctx,
      );
      expect(badRef.status).toBe('rejected');
      expect(badRef.code).toBe('INVALID_REFERENCE');

      // 3. Create rig
      const created = executeNativeCommand(
        store,
        makeCommandEnvelope('main', 'rig.create', { kind: 'document', address: pageAddr }, { rig: rig1 }),
        ctx,
      );
      expect(created.status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs).toHaveLength(1);

      // 4. Coalesced updates merge into 1 undo step
      const updatedA: RigDefinition = { ...rig1, name: 'Arm Drag 1' };
      const updatedB: RigDefinition = { ...rig1, name: 'Arm Drag 2' };
      expect(
        executeNativeCommand(
          store,
          makeCommandEnvelope('main', 'rig.update', { kind: 'document', address: pageAddr }, { rig: updatedA, coalesceKey: 'rig-rename' }),
          ctx,
        ).status,
      ).toBe('applied');
      expect(
        executeNativeCommand(
          store,
          makeCommandEnvelope('main', 'rig.update', { kind: 'document', address: pageAddr }, { rig: updatedB, coalesceKey: 'rig-rename' }),
          ctx,
        ).status,
      ).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs?.[0].name).toBe('Arm Drag 2');

      // Single undo jumps straight back from 'Arm Drag 2' to 'Arm Rig'
      const projectTarget = { kind: 'project' as const, projectId: initialProject.metadata.id };
      expect(executeNativeCommand(store, makeCommandEnvelope('main', 'history.undo', projectTarget, {}), ctx).status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs?.[0].name).toBe('Arm Rig');

      // Redo restores 'Arm Drag 2'
      expect(executeNativeCommand(store, makeCommandEnvelope('main', 'history.redo', projectTarget, {}), ctx).status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs?.[0].name).toBe('Arm Drag 2');

      // 5. Deleting bound node strips dangling binding automatically
      const astView = createDocumentAstView(store.getSnapshot().editorState.project.pages[0].document, pageAddr);
      const delNode = executeNativeCommand(
        store,
        makeCommandEnvelope('main', 'node.delete', { kind: 'document', address: pageAddr }, { nodes: [astView.getNodeRef('rect-1')!] }),
        ctx,
      );
      expect(delNode.status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs?.[0].bindings).toEqual([]);

      // 6. Delete rig + Undo restores rig
      const delRig = executeNativeCommand(
        store,
        makeCommandEnvelope('main', 'rig.delete', { kind: 'document', address: pageAddr }, { rigId: 'rig-cmd-1' }),
        ctx,
      );
      expect(delRig.status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs).toBeUndefined();

      expect(executeNativeCommand(store, makeCommandEnvelope('main', 'history.undo', projectTarget, {}), ctx).status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.rigs).toHaveLength(1);
    });

    it('enforces strict Main Canvas vs Component Canvas isolation for rig commands and supports Component Undo/Redo', () => {
      const baseProject = createInitialProject('Workspace Isolation');
      const compNode = { ...createRectNode(0), id: 'comp-body', x: 0, y: 0, width: 80, height: 40, rotation: 0 };
      const component = buildComponentDefinitionFromNodes([compNode], [compNode.id], 'Character Arm')!;
      const project: FolioProject = {
        ...baseProject,
        components: [component],
      };

      const pageAddr = getActivePageAddress(project);
      const compAddr = getComponentAddress(project, component);
      const rig = makeThreeBoneChainRig('rig-comp-isolated');

      // Main Canvas store CANNOT mutate component rigs
      const mainStore = createCanonicalEditorStore(createEditorState(project), { workspace: 'main' });
      const mainToComp = executeNativeCommand(
        mainStore,
        makeCommandEnvelope('main', 'rig.create', { kind: 'document', address: compAddr }, { rig }),
        makeCommandContext(project.metadata.id, 'main'),
      );
      expect(mainToComp.status).toBe('rejected');
      expect(mainToComp.code).toBe('TARGET_SCOPE_MISMATCH');

      // Component Canvas store CANNOT mutate page rigs
      const compStore = createCanonicalEditorStore(createEditorState(project), { workspace: 'component' });
      const compToPage = executeNativeCommand(
        compStore,
        makeCommandEnvelope('component', 'rig.create', { kind: 'document', address: pageAddr }, { rig }),
        makeCommandContext(project.metadata.id, 'component'),
      );
      expect(compToPage.status).toBe('rejected');
      expect(compToPage.code).toBe('TARGET_SCOPE_MISMATCH');

      // Component Canvas without component.update permission is rejected
      const missingCompPerm = executeNativeCommand(
        compStore,
        makeCommandEnvelope('component', 'rig.create', { kind: 'document', address: compAddr }, { rig }),
        makeCommandContext(project.metadata.id, 'component', ['rig.update']),
      );
      expect(missingCompPerm.status).toBe('rejected');
      expect(missingCompPerm.code).toBe('PERMISSION_DENIED');

      // Component Canvas WITH rig.update + component.update succeeds, updates, and Undo/Redo works
      const compCtx = makeCommandContext(project.metadata.id, 'component');
      const created = executeNativeCommand(
        compStore,
        makeCommandEnvelope('component', 'rig.create', { kind: 'document', address: compAddr }, { rig }),
        compCtx,
      );
      expect(created.status).toBe('applied');
      expect(compStore.getSnapshot().editorState.project.components[0].document.rigs).toHaveLength(1);

      const projectTarget = { kind: 'project' as const, projectId: project.metadata.id };
      expect(executeNativeCommand(compStore, makeCommandEnvelope('component', 'history.undo', projectTarget, {}), compCtx).status).toBe('applied');
      expect(compStore.getSnapshot().editorState.project.components[0].document.rigs).toBeUndefined();

      expect(executeNativeCommand(compStore, makeCommandEnvelope('component', 'history.redo', projectTarget, {}), compCtx).status).toBe('applied');
      expect(compStore.getSnapshot().editorState.project.components[0].document.rigs).toHaveLength(1);
    });
  });

  describe('F. Safety, validation & fault isolation', () => {
    it('detects cycles, missing parents, duplicate IDs, non-positive length, NaN/Infinity, invalid limits & invalid roots', () => {
      // 1. Cycle (A -> B -> A)
      const cyclicRig = makeRig({
        id: 'rig-cycle',
        name: 'Cyclic',
        rootBoneId: 'a',
        bones: [
          makeBone({ id: 'a', parentBoneId: 'b', length: 50 }),
          makeBone({ id: 'b', parentBoneId: 'a', length: 50 }),
        ],
      });
      const cyclicValidation = validateRigHierarchy(cyclicRig);
      expect(cyclicValidation.valid).toBe(false);
      expect(cyclicValidation.diagnostics.some((d) => d.code === 'HIERARCHY_CYCLE')).toBe(true);
      expect(cyclicValidation.diagnostics.some((d) => d.code === 'ROOT_HAS_PARENT')).toBe(true);
      expect(evaluateRigFk(cyclicRig, {}).valid).toBe(false);

      // 2. Missing parent + duplicate bone ID + non-positive length + inverted limits + NaN
      const brokenRig = makeRig({
        id: 'rig-broken',
        name: 'Broken',
        rootBoneId: 'root',
        rootAnchor: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
        bones: [
          makeBone({ id: 'root', parentBoneId: null, length: 0 }),
          makeBone({ id: 'dup', parentBoneId: 'missing-parent', length: -10 }),
          makeBone({ id: 'dup', parentBoneId: 'root', length: 40 }),
          makeBone({
            id: 'bad-limits',
            parentBoneId: 'root',
            length: 40,
            joint: { type: 'hinge', limits: { minRotationDeg: 90, maxRotationDeg: -90 } },
          }),
        ],
        bindings: [
          {
            id: 'bind-dup',
            kind: 'rigid',
            boneId: 'unknown-bone',
            targetNodeId: 'n1',
            offsetX: 0,
            offsetY: 0,
            rotationOffsetDeg: 0,
          },
          {
            id: 'bind-dup',
            kind: 'rigid',
            boneId: 'root',
            targetNodeId: 'n1',
            offsetX: Number.NaN,
            offsetY: 0,
            rotationOffsetDeg: 0,
          },
        ],
      });
      const brokenPrepared = buildPreparedRig(brokenRig);
      expect(brokenPrepared.valid).toBe(false);
      const codes = new Set(brokenPrepared.diagnostics.map((d) => d.code));
      expect(codes.has('NON_FINITE_VALUE')).toBe(true);
      expect(codes.has('INVALID_BONE_LENGTH')).toBe(true);
      expect(codes.has('MISSING_PARENT_BONE')).toBe(true);
      expect(codes.has('DUPLICATE_BONE_ID')).toBe(true);
      expect(codes.has('INVALID_JOINT_LIMITS')).toBe(true);
      expect(codes.has('INVALID_BINDING_BONE')).toBe(true);
      expect(codes.has('DUPLICATE_BINDING_ID')).toBe(true);
    });

    it('sanitizes NaN/Infinity runtime poses without poisoning valid rig output', () => {
      const rig = makeThreeBoneChainRig();
      const res = evaluateRigFk(rig, {
        'bone-root': {
          rotationDeg: Number.NaN,
          translateX: Number.POSITIVE_INFINITY,
          translateY: Number.NEGATIVE_INFINITY,
          stretch: Number.NaN,
        },
      });
      expect(res.valid).toBe(true);
      expect(Number.isFinite(res.bonesById['bone-root'].tailX)).toBe(true);
      expect(Number.isFinite(res.bonesById['bone-tip'].tailY)).toBe(true);
      expect(res.bonesById['bone-root'].tailX).toBeCloseTo(200, 4);
    });

    it('isolates one broken rig so another valid rig in the same document still evaluates cleanly', () => {
      const project = createInitialProject('Fault Isolation');
      const rect = { ...createRectNode(0), id: 'good-rect', x: 100, y: 200, width: 50, height: 30, rotation: 0 };
      const goodRigBase = makeThreeBoneChainRig('rig-good');
      const binding = createRigidBoneBinding(goodRigBase, 'bone-root', rect, { id: 'bind-good' });
      const goodRig: RigDefinition = { ...goodRigBase, bindings: [binding] };

      const badRig = makeRig({
        id: 'rig-bad',
        name: 'Broken Cycle',
        rootBoneId: 'x',
        bones: [
          makeBone({ id: 'x', parentBoneId: 'y', length: 50 }),
          makeBone({ id: 'y', parentBoneId: 'x', length: 50 }),
        ],
      });

      const doc: FolioDocument = {
        ...project.pages[0].document,
        nodes: [rect],
        rigs: [badRig, goodRig],
      };

      const evalRes = evaluateDocumentRigsFk(doc, {
        'rig-good': { 'bone-root': { rotationDeg: 90 } },
      });

      expect(evalRes.results).toHaveLength(2);
      expect(evalRes.results[0].rigId).toBe('rig-bad');
      expect(evalRes.results[0].valid).toBe(false);
      expect(evalRes.results[0].boundNodePoses).toEqual({});

      expect(evalRes.results[1].rigId).toBe('rig-good');
      expect(evalRes.results[1].valid).toBe(true);
      expect(evalRes.poseLayers).toHaveLength(1);
      expect(evalRes.poseLayers[0].source).toBe('rig-fk');
      expect(evalRes.poseLayers[0].poses['good-rect'].rotation).toBeCloseTo(90, 2);
    });
  });

  describe('G. Unified Motion Runtime integration, priority/space composition & Component Instance isolation', () => {
    it('caches PreparedRig via WeakMap and produces identical deterministic results across repeated evaluations', () => {
      const rig = makeThreeBoneChainRig();
      const p1 = getPreparedRig(rig);
      const p2 = getPreparedRig(rig);
      expect(p1).toBe(p2);

      const poses: RigPoseMap = {
        'bone-root': { rotationDeg: 33.5 },
        'bone-mid': { rotationDeg: -17.25 },
        'bone-tip': { rotationDeg: 11.75 },
      };
      const r1 = evaluateRigFk(rig, poses);
      const r2 = evaluateRigFk(rig, poses);
      expect(r1).toEqual(r2);

      // Scratch buffer kernel matches structured evaluation
      const scratch = createRigFkScratchBuffer(8);
      evaluatePreparedRigFkIntoBuffer(p1, poses, scratch);
      expect(scratch.tailX[2]).toBeCloseTo(r1.bonesById['bone-tip'].tailX, 5);
      expect(scratch.tailY[2]).toBeCloseTo(r1.bonesById['bone-tip'].tailY, 5);
    });

    it('composes MotionPoseLayer with explicit priority, absolute vs delta space, and preserves Phase 1 clip behavior', () => {
      const project = createInitialProject('Motion + Rig Composition');
      const rect = { ...createRectNode(0), id: 'box-1', x: 100, y: 100, width: 60, height: 40, rotation: 10 };
      const clip = createAnimationClip({
        id: 'clip-1',
        name: 'Move Box',
        pageId: project.pages[0].id,
        durationMs: 1000,
        tracks: [
          {
            id: 'tr-x',
            targetNodeId: 'box-1',
            property: 'x',
            keyframes: [
              { id: 'k1', timeMs: 0, value: 100, easing: 'linear' },
              { id: 'k2', timeMs: 1000, value: 300, easing: 'linear' },
            ],
          },
          {
            id: 'tr-op',
            targetNodeId: 'box-1',
            property: 'opacity',
            keyframes: [
              { id: 'k3', timeMs: 0, value: 0.2, easing: 'linear' },
              { id: 'k4', timeMs: 1000, value: 0.8, easing: 'linear' },
            ],
          },
        ],
      });

      const docWithoutRigs: FolioDocument = {
        ...project.pages[0].document,
        nodes: [rect],
      };

      // Phase 1 parity when document.rigs is absent
      const phase1Doc = evaluateDocumentClipsAtTime(docWithoutRigs, [clip], 500);
      const unifiedNoRig = evaluateDocumentWithRigsAtTime(docWithoutRigs, [clip], 500);
      expect(unifiedNoRig.document.nodes[0].x).toBeCloseTo(phase1Doc.nodes[0].x, 4);
      expect(unifiedNoRig.document.nodes[0].opacity).toBeCloseTo(phase1Doc.nodes[0].opacity, 4);

      // Explicit absolute + delta composition & priority ordering
      const baseNodesById = new Map<string, DesignNode>([[rect.id, rect]]);
      const layers: MotionPoseLayer[] = [
        {
          id: 'layer-rig-delta',
          source: 'rig-fk',
          blendMode: 'additive',
          coordinateSpace: 'delta',
          priority: MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'],
          weight: 1,
          poses: { 'box-1': { x: 25, rotation: 30 } },
        },
        {
          id: 'layer-clip-abs',
          source: 'keyframe-clip',
          blendMode: 'override',
          coordinateSpace: 'absolute',
          priority: MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'],
          weight: 1,
          poses: { 'box-1': { x: 200, opacity: 0.5 } },
        },
      ];
      // Even though rig layer was pushed first in array, priority 100 (clip) runs before priority 200 (rig)!
      const composed = composeMotionPoseLayers(layers, { baseNodesById });
      expect(composed['box-1'].x).toBeCloseTo(225, 4);
      expect(composed['box-1'].rotation).toBeCloseTo(40, 4); // base 10 + delta 30
      expect(composed['box-1'].opacity).toBeCloseTo(0.5, 4);

      // Partial weight override blends cleanly against base AST
      const blended = composeMotionPoseLayers(
        [
          {
            id: 'half-rig',
            source: 'rig-fk',
            blendMode: 'override',
            coordinateSpace: 'absolute',
            priority: 200,
            weight: 0.5,
            poses: { 'box-1': { x: 200, rotation: 50 } },
          },
        ],
        { baseNodesById },
      );
      expect(blended['box-1'].x).toBeCloseTo(150, 4); // lerp(100, 200, 0.5)
      expect(blended['box-1'].rotation).toBeCloseTo(30, 4); // lerp(10, 50, 0.5)
    });

    it('isolates 10 sibling Component Instances and nested Component Instances with scoped IDs and zero leakage', () => {
      const sleeveNode: DesignNode = {
        ...createRectNode(0),
        id: 'node-sleeve',
        x: 20,
        y: 10,
        width: 80,
        height: 24,
        rotation: 0,
      };
      const baseComp = buildComponentDefinitionFromNodes([sleeveNode], [sleeveNode.id], 'Rigged Arm')!;
      const masterNode = baseComp.document.nodes[0];
      const rigBase = makeRig({
        id: 'rig-arm',
        name: 'Master Arm',
        rootBoneId: 'bone-upper',
        rootAnchor: { x: 20, y: 22 },
        bones: [
          makeBone({ id: 'bone-upper', parentBoneId: null, length: 80, joint: { type: 'hinge' } }),
          makeBone({ id: 'bone-lower', parentBoneId: 'bone-upper', length: 60, joint: { type: 'hinge' } }),
        ],
      });
      const bindSleeve = createRigidBoneBinding(rigBase, 'bone-upper', masterNode, { id: 'bind-sleeve' });
      const masterComp: ComponentDefinition = {
        ...baseComp,
        document: {
          ...baseComp.document,
          rigs: [{ ...rigBase, bindings: [bindSleeve] }],
        },
      };

      const masterSnapshotBefore = JSON.stringify(masterComp);

      // 10 sibling instances with 10 distinct poses
      const instanceResults = Array.from({ length: 10 }, (_, idx) => {
        const inst = createComponentInstance(masterComp, idx * 120, 40);
        const instancePath = `inst-${idx}-${inst.id}`;
        const angle = idx * 15;
        return {
          idx,
          angle,
          instancePath,
          eval: evaluateComponentInstanceWithRigsAtTime(masterComp, instancePath, 0, {
            'rig-arm': { 'bone-upper': { rotationDeg: angle } },
          }),
        };
      });

      const seenScopedRigIds = new Set<string>();
      const seenScopedNodeIds = new Set<string>();

      for (const entry of instanceResults) {
        const expectedScopedRigId = scopeRigId(entry.instancePath, 'rig-arm');
        const expectedScopedBoneId = scopeBoneId(entry.instancePath, 'bone-upper');
        const expectedScopedNodeId = scopeNodeId(entry.instancePath, masterNode.id);

        expect(entry.eval.rigs.results[0].rigId).toBe('rig-arm'); // source ID preserved
        expect(entry.eval.rigs.results[0].scopedRigId).toBe(expectedScopedRigId);
        expect(entry.eval.rigs.results[0].bonesById['bone-upper'].boneId).toBe('bone-upper');
        expect(entry.eval.rigs.results[0].bonesById['bone-upper'].scopedBoneId).toBe(expectedScopedBoneId);
        expect(entry.eval.rigs.results[0].bonesById['bone-upper'].worldRotationDeg).toBeCloseTo(entry.angle, 3);
        expect(entry.eval.scopedPoses[expectedScopedNodeId].rotation).toBeCloseTo(entry.angle, 2);

        seenScopedRigIds.add(expectedScopedRigId);
        seenScopedNodeIds.add(expectedScopedNodeId);
      }

      expect(seenScopedRigIds.size).toBe(10);
      expect(seenScopedNodeIds.size).toBe(10);

      // Nested instance isolation: outer-1__inner-2 vs outer-1__inner-3
      const nestedA = evaluateComponentInstanceRigsFk(masterComp, 'outer-1__inner-2', {
        'rig-arm': { 'bone-upper': { rotationDeg: 25 }, 'bone-lower': { rotationDeg: 10 } },
      });
      const nestedB = evaluateComponentInstanceRigsFk(masterComp, 'outer-1__inner-3', {
        'rig-arm': { 'bone-upper': { rotationDeg: -40 }, 'bone-lower': { rotationDeg: -20 } },
      });

      expect(nestedA.results[0].scopedRigId).toBe('outer-1__inner-2__rig-arm');
      expect(nestedB.results[0].scopedRigId).toBe('outer-1__inner-3__rig-arm');
      expect(nestedA.results[0].bonesById['bone-lower'].worldRotationDeg).toBeCloseTo(35, 3);
      expect(nestedB.results[0].bonesById['bone-lower'].worldRotationDeg).toBeCloseTo(-60, 3);

      // Master component AST & source IDs remain 100% immutable
      expect(JSON.stringify(masterComp)).toBe(masterSnapshotBefore);
    });
  });
});
