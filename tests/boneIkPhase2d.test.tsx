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
import { ToolRail } from '../src/app/workspace/ToolRail';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DocumentRigPoseInput,
  RectNode,
  RigBone,
  RigDefinition,
  RigPoseMap,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import {
  createAnimationClip,
  evaluateClipBonePosesAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
  recordRigPoseSnapshotInClip,
} from '../src/engines/animation';
import { BoneCanvasOverlay } from '../src/engines/canvas/BoneCanvasOverlay';
import {
  ANIMATION_TOOL_GROUPS,
  findStudioToolByShortcut,
  getStudioTool,
  getStudioToolGroupsForWorkspace,
  isToolAvailableInWorkspace,
} from '../src/engines/canvas/tools/studioRegistry';
import { getAnimationToolDispatchSpec } from '../src/engines/canvas/tools/animation-tools';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import {
  addBoneToHierarchy,
  bindNodeToBone,
  createRigFkScratchBuffer,
  createRigFromDrag,
  evaluateComponentInstanceRigsFk,
  evaluateDocumentRigsFk,
  evaluateRigFk,
  solveRigIk,
} from '../src/engines/rig';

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
      const fnType = vnode.type as unknown;
      if (
        fnType &&
        (typeof fnType === 'object' || typeof fnType === 'function') &&
        'type' in (fnType as Record<string, unknown>) &&
        typeof (fnType as { type?: unknown }).type === 'function'
      ) {
        try {
          const rendered = (
            (fnType as { type: (props: Record<string, unknown>) => unknown }).type
          )(vnode.props ?? {});
          if (rendered !== undefined) walk(rendered);
        } catch {
          // Ignore memoized/class components that require Preact runtime context
        }
      } else if (typeof fnType === 'function') {
        try {
          const rendered = (fnType as (props: Record<string, unknown>) => unknown)(vnode.props ?? {});
          if (rendered !== undefined) walk(rendered);
        } catch {
          // Ignore class/runtime components
        }
      }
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

function makeChainRig(
  bones: RigBone[],
  options: {
    id?: string;
    rootAnchorX?: number;
    rootAnchorY?: number;
    rootAnchorPinned?: boolean;
  } = {},
): RigDefinition {
  return {
    id: options.id ?? 'rig-ik-test',
    name: 'IK Test Rig',
    schemaVersion: 1,
    rootBoneId: bones[0].id,
    rootAnchor: {
      x: options.rootAnchorX ?? 100,
      y: options.rootAnchorY ?? 100,
      pinned: options.rootAnchorPinned ?? true,
    },
    bones,
    bindings: [],
  };
}

function makeHingeBone(
  id: string,
  parentBoneId: string | null,
  length = 100,
  limits?: { minRotationDeg?: number; maxRotationDeg?: number },
  capabilities: RigBone['capabilities'] = { rigid: true },
): RigBone {
  return {
    id,
    name: id,
    parentBoneId,
    attachRatio: 1,
    joint: { type: 'hinge', limits },
    capabilities,
    restPose: { x: 0, y: 0, rotationDeg: 0, length, scaleX: 1, scaleY: 1 },
  };
}

function assertAllPoseNumbersFinite(poses: RigPoseMap) {
  for (const pose of Object.values(poses)) {
    for (const val of Object.values(pose)) {
      if (val !== undefined) {
        expect(Number.isFinite(val)).toBe(true);
      }
    }
  }
}

describe('Phase 2D — Native 2D Constrained CCD IK Solver (Unit Tests)', () => {
  it('1. reaches an exact target with a 2-bone hinge chain and matches FOLIO FK evaluation', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 100),
      makeHingeBone('b1', 'b0', 100),
    ]);
    const target = { x: 200, y: 200 }; // Distance from root (100,100) is ~141.4px <= 200px

    const result = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target,
      tolerancePx: 0.5,
    });

    expect(result.valid).toBe(true);
    expect(result.status).toBe('reached');
    expect(result.chainBoneIds).toEqual(['b1', 'b0']);
    expect(result.errorPx).toBeLessThanOrEqual(0.5);
    expect(result.iterations).toBeGreaterThan(0);

    // Cross-check against FOLIO's authoritative FK evaluator
    const fk = evaluateRigFk(rig, result.poses);
    expect(fk.valid).toBe(true);
    const fkEnd = fk.bonesById.b1;
    expect(Math.hypot(fkEnd.tailX - target.x, fkEnd.tailY - target.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(fkEnd.tailX - result.endEffectorPosition.x)).toBeLessThan(1e-6);
    expect(Math.abs(fkEnd.tailY - result.endEffectorPosition.y)).toBeLessThan(1e-6);
  });

  it('2. solves a multi-bone chain (>2 bones) accurately and supports optional chainLength', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 60),
      makeHingeBone('b1', 'b0', 60),
      makeHingeBone('b2', 'b1', 60),
      makeHingeBone('b3', 'b2', 60),
    ]);
    const target = { x: 240, y: 230 };

    const fullResult = solveRigIk(rig, {
      endEffectorBoneId: 'b3',
      target,
      tolerancePx: 0.5,
      maxIterations: 40,
    });

    expect(fullResult.valid).toBe(true);
    expect(fullResult.status).toBe('reached');
    expect(fullResult.chainBoneIds).toEqual(['b3', 'b2', 'b1', 'b0']);
    expect(fullResult.errorPx).toBeLessThanOrEqual(0.5);

    // Partial chainLength = 2 leaves b0 and b1 untouched
    const partialInitial: RigPoseMap = { b0: { rotationDeg: 15 }, b1: { rotationDeg: -10 } };
    const partialResult = solveRigIk(rig, {
      endEffectorBoneId: 'b3',
      target: { x: 260, y: 170 },
      initialPoses: partialInitial,
      chainLength: 2,
    });
    expect(partialResult.chainBoneIds).toEqual(['b3', 'b2']);
    expect(partialResult.poses.b0).toEqual({ rotationDeg: 15 });
    expect(partialResult.poses.b1).toEqual({ rotationDeg: -10 });
  });

  it('3. strictly obeys hinge rotation limits and reports constrained status when limits block target', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 100, { minRotationDeg: -20, maxRotationDeg: 20 }),
      makeHingeBone('b1', 'b0', 100, { minRotationDeg: -20, maxRotationDeg: 20 }),
    ]);
    // Target is at 90 degrees downward within distance 140px (geometrically reachable without limits, blocked by ±20° limits)
    const target = { x: 100, y: 240 };

    const result = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target,
    });

    expect(result.valid).toBe(true);
    expect(result.status).toBe('constrained');
    expect(result.poses.b0.rotationDeg).toBeGreaterThanOrEqual(-20 - 1e-6);
    expect(result.poses.b0.rotationDeg).toBeLessThanOrEqual(20 + 1e-6);
    expect(result.poses.b1.rotationDeg).toBeGreaterThanOrEqual(-20 - 1e-6);
    expect(result.poses.b1.rotationDeg).toBeLessThanOrEqual(20 + 1e-6);
    expect(result.clampedBoneIds.length).toBeGreaterThan(0);
    expect(result.diagnostics.some((d) => d.code === 'joint-limit-clamped')).toBe(true);
  });

  it('4. never moves fixed joints (neither alone nor embedded inside a chain)', () => {
    const allFixedRig = makeChainRig([
      {
        id: 'f0',
        name: 'Fixed Root',
        parentBoneId: null,
        attachRatio: 1,
        joint: { type: 'fixed' },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
      },
      {
        id: 'f1',
        name: 'Fixed Child',
        parentBoneId: 'f0',
        attachRatio: 1,
        joint: { type: 'fixed' },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
      },
    ]);

    const allFixedRes = solveRigIk(allFixedRig, {
      endEffectorBoneId: 'f1',
      target: { x: 180, y: 220 },
    });
    expect(allFixedRes.valid).toBe(true);
    expect(allFixedRes.status).toBe('constrained');
    expect(allFixedRes.iterations).toBe(0);
    expect(allFixedRes.diagnostics.some((d) => d.code === 'no-movable-joints')).toBe(true);

    // Mixed chain: hinge -> fixed -> hinge; fixed middle bone stays at 0 local motion
    const mixedRig = makeChainRig([
      makeHingeBone('h0', null, 80),
      {
        id: 'f_mid',
        name: 'Fixed Mid',
        parentBoneId: 'h0',
        attachRatio: 1,
        joint: { type: 'fixed' },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60, scaleX: 1, scaleY: 1 },
      },
      makeHingeBone('h2', 'f_mid', 80),
    ]);
    const mixedRes = solveRigIk(mixedRig, {
      endEffectorBoneId: 'h2',
      target: { x: 200, y: 220 },
    });
    expect(mixedRes.valid).toBe(true);
    expect(mixedRes.status).toBe('reached');
    const fk = evaluateRigFk(mixedRig, mixedRes.poses);
    expect(fk.bonesById.f_mid.clampedLocalPose.rotationDeg).toBe(0);
    expect(fk.bonesById.f_mid.clampedLocalPose.translateX).toBe(0);
    expect(fk.bonesById.f_mid.clampedLocalPose.translateY).toBe(0);
  });

  it('5. moves slider joints strictly along their normalized sliderAxis within slide bounds', () => {
    const rig = makeChainRig(
      [
        {
          id: 's0',
          name: 'Slider Bone',
          parentBoneId: null,
          attachRatio: 1,
          joint: {
            type: 'slider',
            sliderAxis: { x: 0, y: 1 }, // Vertical slider
            limits: { minTranslate: -40, maxTranslate: 60 },
          },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
        },
      ],
      { rootAnchorPinned: false },
    );

    // On-axis reachable target: tail starts at (180, 100), move down by +45px to (180, 145)
    const onAxis = solveRigIk(rig, {
      endEffectorBoneId: 's0',
      target: { x: 180, y: 145 },
      tolerancePx: 0.01,
    });
    expect(onAxis.status).toBe('reached');
    expect(onAxis.poses.s0.slide).toBeCloseTo(45, 1);

    // Off-axis + beyond limit target: (280, 260) -> clamps slide at maxTranslate = 60, zero X drift
    const offAxis = solveRigIk(rig, {
      endEffectorBoneId: 's0',
      target: { x: 280, y: 260 },
    });
    expect(offAxis.valid).toBe(true);
    expect(offAxis.poses.s0.slide).toBeCloseTo(60, 1);
    const fk = evaluateRigFk(rig, offAxis.poses);
    expect(fk.bonesById.s0.headX).toBeCloseTo(100, 4);
    expect(fk.bonesById.s0.headY).toBeCloseTo(160, 4);
    expect(fk.bonesById.s0.clampedLocalPose.rotationDeg).toBe(0);
  });

  it('6. solves free joints with both rotation and bounded translation without violating limits', () => {
    const rig = makeChainRig(
      [
        {
          id: 'fr0',
          name: 'Free Bone',
          parentBoneId: null,
          attachRatio: 1,
          joint: {
            type: 'free',
            limits: {
              minRotationDeg: -45,
              maxRotationDeg: 45,
              minTranslateX: -30,
              maxTranslateX: 30,
              minTranslateY: -25,
              maxTranslateY: 25,
            },
          },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
        },
      ],
      { rootAnchorPinned: false },
    );

    // Reachable using translation + rotation inside bounds: tail at (180,100) -> (205, 120)
    const reached = solveRigIk(rig, {
      endEffectorBoneId: 'fr0',
      target: { x: 205, y: 120 },
    });
    expect(reached.status).toBe('reached');
    expect(reached.errorPx).toBeLessThanOrEqual(0.5);

    // Beyond both rotation and translation limits -> clamps cleanly inside limits
    const clamped = solveRigIk(rig, {
      endEffectorBoneId: 'fr0',
      target: { x: 350, y: 350 },
    });
    expect(clamped.poses.fr0.rotationDeg).toBeLessThanOrEqual(45 + 1e-6);
    expect(clamped.poses.fr0.rotationDeg).toBeGreaterThanOrEqual(-45 - 1e-6);
    expect(clamped.poses.fr0.translateX).toBeLessThanOrEqual(30 + 1e-6);
    expect(clamped.poses.fr0.translateX).toBeGreaterThanOrEqual(-30 - 1e-6);
    expect(clamped.poses.fr0.translateY).toBeLessThanOrEqual(25 + 1e-6);
    expect(clamped.poses.fr0.translateY).toBeGreaterThanOrEqual(-25 - 1e-6);
  });

  it('7. respects anchor capability and rootAnchor.pinned by locking local translation while preserving allowed rotation', () => {
    const pinnedRootRig = makeChainRig(
      [
        {
          id: 'r0',
          name: 'Pinned Free Root',
          parentBoneId: null,
          attachRatio: 1,
          joint: {
            type: 'free',
            limits: {
              minRotationDeg: -180,
              maxRotationDeg: 180,
              minTranslateX: -200,
              maxTranslateX: 200,
              minTranslateY: -200,
              maxTranslateY: 200,
            },
          },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 100, scaleX: 1, scaleY: 1 },
        },
        makeHingeBone('r1', 'r0', 100),
      ],
      { rootAnchorPinned: true },
    );

    const resPinned = solveRigIk(pinnedRootRig, {
      endEffectorBoneId: 'r1',
      target: { x: 100, y: 250 },
    });
    expect(resPinned.valid).toBe(true);
    expect(resPinned.status).toBe('reached');
    const fkPinned = evaluateRigFk(pinnedRootRig, resPinned.poses);
    // Root head stays pinned at (100, 100), zero translation, while rotating freely
    expect(fkPinned.bonesById.r0.headX).toBeCloseTo(100, 5);
    expect(fkPinned.bonesById.r0.headY).toBeCloseTo(100, 5);
    expect(fkPinned.bonesById.r0.clampedLocalPose.translateX).toBe(0);
    expect(fkPinned.bonesById.r0.clampedLocalPose.translateY).toBe(0);
    expect(Math.abs(fkPinned.bonesById.r0.clampedLocalPose.rotationDeg)).toBeGreaterThan(5);

    // Anchor capability on a child slider bone locks its slide to 0
    const anchoredChildRig = makeChainRig(
      [
        makeHingeBone('a0', null, 80),
        {
          id: 'a1',
          name: 'Anchored Slider',
          parentBoneId: 'a0',
          attachRatio: 1,
          joint: { type: 'slider', sliderAxis: { x: 1, y: 0 }, limits: { minTranslate: -50, maxTranslate: 50 } },
          capabilities: { rigid: true, anchor: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 80, scaleX: 1, scaleY: 1 },
        },
      ],
      { rootAnchorPinned: false },
    );
    const resAnchored = solveRigIk(anchoredChildRig, {
      endEffectorBoneId: 'a1',
      target: { x: 320, y: 100 },
    });
    expect(resAnchored.poses.a1.slide).toBe(0);
    const fkAnchored = evaluateRigFk(anchoredChildRig, resAnchored.poses);
    expect(fkAnchored.bonesById.a1.clampedLocalPose.translateX).toBe(0);
    expect(fkAnchored.bonesById.a1.clampedLocalPose.translateY).toBe(0);
  });

  it('8. handles unreachable targets safely without NaN, Infinity, or crashes', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 100),
      makeHingeBone('b1', 'b0', 100),
    ]);

    const farResult = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: 900, y: 600 },
    });
    expect(farResult.valid).toBe(true);
    expect(farResult.status).toBe('unreachable');
    expect(Number.isFinite(farResult.errorPx)).toBe(true);
    expect(farResult.errorPx).toBeGreaterThan(100);
    expect(Number.isFinite(farResult.endEffectorPosition.x)).toBe(true);
    expect(Number.isFinite(farResult.endEffectorPosition.y)).toBe(true);
    assertAllPoseNumbersFinite(farResult.poses);

    // Non-finite target coords handled safely without NaN/Infinity/throw
    const nanResult = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
    });
    expect(nanResult.valid).toBe(false);
    expect(nanResult.status).toBe('invalid');
    expect(Number.isFinite(nanResult.errorPx)).toBe(true);
    expect(Number.isFinite(nanResult.target.x)).toBe(true);
    expect(Number.isFinite(nanResult.target.y)).toBe(true);
    assertAllPoseNumbersFinite(nanResult.poses);
  });

  it('9. does not mutate rig or initialPoses and produces strictly deterministic output', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 90),
      makeHingeBone('b1', 'b0', 80),
      makeHingeBone('b2', 'b1', 70),
    ]);
    const initialPoses: RigPoseMap = {
      b0: { rotationDeg: 10 },
      b1: { rotationDeg: -15 },
      b2: { rotationDeg: 5 },
    };
    const rigBefore = JSON.stringify(rig);
    const posesBefore = JSON.stringify(initialPoses);
    const scratch = createRigFkScratchBuffer(8);

    const run1 = solveRigIk(rig, {
      endEffectorBoneId: 'b2',
      target: { x: 220, y: 240 },
      initialPoses,
      scratch,
    });
    const run2 = solveRigIk(rig, {
      endEffectorBoneId: 'b2',
      target: { x: 220, y: 240 },
      initialPoses,
      scratch,
    });

    expect(JSON.stringify(rig)).toBe(rigBefore);
    expect(JSON.stringify(initialPoses)).toBe(posesBefore);
    expect(run1).toEqual(run2);
  });

  it('10. preserves all initial poses on sibling branches outside the active IK chain', () => {
    const rig = makeChainRig([
      makeHingeBone('root', null, 80),
      makeHingeBone('armL', 'root', 80),
      makeHingeBone('handL', 'armL', 60),
      makeHingeBone('armR', 'root', 80),
      makeHingeBone('handR', 'armR', 60),
    ]);
    const initialPoses: RigPoseMap = {
      armR: { rotationDeg: -42 },
      handR: { rotationDeg: 27 },
    };

    const result = solveRigIk(rig, {
      endEffectorBoneId: 'handL',
      target: { x: 180, y: 220 },
      initialPoses,
    });

    expect(result.chainBoneIds).toEqual(['handL', 'armL', 'root']);
    expect(result.poses.armR).toEqual({ rotationDeg: -42 });
    expect(result.poses.handR).toEqual({ rotationDeg: 27 });
  });

  it('11. preserves stretch / squashStretch channels and never mutates Rest Pose', () => {
    const rig = makeChainRig([
      makeHingeBone('s0', null, 100, undefined, { rigid: false, stretch: true, squashStretch: true }),
      makeHingeBone('s1', 's0', 100, undefined, { rigid: false, stretch: true }),
    ]);
    const restBefore = structuredClone(rig.bones.map((b) => b.restPose));
    const initialPoses: RigPoseMap = {
      s0: { rotationDeg: 0, stretch: 1.35, squashStrength: 0.7 },
      s1: { rotationDeg: 0, stretch: 1.2 },
    };

    const result = solveRigIk(rig, {
      endEffectorBoneId: 's1',
      target: { x: 220, y: 260 },
      initialPoses,
    });

    expect(result.status).toBe('reached');
    expect(result.poses.s0.stretch).toBe(1.35);
    expect(result.poses.s0.squashStrength).toBe(0.7);
    expect(result.poses.s1.stretch).toBe(1.2);
    expect(rig.bones.map((b) => b.restPose)).toEqual(restBefore);

    // Rigid capability overrides stretch in FK; IK reach classification must match FK
    const rigidOverrideRig = makeChainRig([
      makeHingeBone('r0', null, 100, undefined, { rigid: true, stretch: true }),
    ]);
    const rigidRes = solveRigIk(rigidOverrideRig, {
      endEffectorBoneId: 'r0',
      target: { x: 240, y: 100 }, // 140px from root; rigid locks length at 100px -> unreachable
      initialPoses: { r0: { stretch: 2.0 } },
    });
    expect(rigidRes.status).toBe('unreachable');
    expect(rigidRes.errorPx).toBeCloseTo(40, 1);
  });

  it('12. handles corrupted, cyclic, or missing-end-effector rigs safely without throwing', () => {
    const cyclicRig = makeChainRig([
      makeHingeBone('c0', 'c1', 80),
      makeHingeBone('c1', 'c0', 80),
    ]);
    const cyclicRes = solveRigIk(cyclicRig, {
      endEffectorBoneId: 'c1',
      target: { x: 150, y: 150 },
    });
    expect(cyclicRes.valid).toBe(false);
    expect(cyclicRes.status).toBe('invalid');
    expect(Number.isFinite(cyclicRes.errorPx)).toBe(true);
    expect(cyclicRes.diagnostics[0]?.code).toBe('invalid-rig');

    const validRig = makeChainRig([makeHingeBone('b0', null, 80)]);
    const missingBoneRes = solveRigIk(validRig, {
      endEffectorBoneId: 'does-not-exist',
      target: { x: 150, y: 150 },
    });
    expect(missingBoneRes.valid).toBe(false);
    expect(missingBoneRes.status).toBe('invalid');
    expect(missingBoneRes.diagnostics[0]?.code).toBe('missing-end-effector');

    const nullRes = solveRigIk(null, {
      endEffectorBoneId: 'b0',
      target: { x: 100, y: 100 },
    });
    expect(nullRes.valid).toBe(false);
    expect(nullRes.status).toBe('invalid');
  });
});

describe('Phase 2D — Native IK Integration (Tool Rack, Scopes, Timeline, Persistence & Export)', () => {
  it('13. integrates bone-ik into Contextual Animation Tool Rack without changing Design Mode and guards disabled state', () => {
    const designGroups = getStudioToolGroupsForWorkspace('main', 'design');
    const animGroups = getStudioToolGroupsForWorkspace('main', 'animation');

    expect(designGroups.flatMap((g) => g.tools)).not.toContain('bone-ik');
    expect(animGroups.flatMap((g) => g.tools)).toContain('bone-ik');
    expect(isToolAvailableInWorkspace('bone-ik', 'main', 'design')).toBe(false);
    expect(isToolAvailableInWorkspace('bone-ik', 'main', 'animation')).toBe(true);
    expect(isToolAvailableInWorkspace('bone-ik', 'component', 'animation')).toBe(true);
    expect(findStudioToolByShortcut('i', false, 'main', 'design')).toBe('eyedropper');
    expect(findStudioToolByShortcut('i', false, 'main', 'animation')).toBe('bone-ik');

    const spec = getAnimationToolDispatchSpec('bone-ik');
    expect(spec.mutatesDesignGeometry).toBe(false);
    expect(spec.usesTransientPose).toBe(true);
    expect(spec.commandTargets).toEqual(['transient-pose']);

    // ToolRail renders bone-ik disabled when no valid rig/end-effector exists
    const disabledRail = ToolRail({
      toolRailRef: { current: null },
      activeEditorId: 'main',
      workspaceMode: 'animation',
      activeCanvasToolId: 'bone-select',
      toolGroups: ANIMATION_TOOL_GROUPS,
      resolveTool: getStudioTool,
      toolRackOpen: null,
      templateInsertMode: 'nodes',
      canUndo: false,
      canRedo: false,
      disabledToolIds: new Set(['bone-ik']),
      disabledToolReasons: { 'bone-ik': 'Select a bone in a valid rig to enable IK.' },
      onCloseTopMenus: vi.fn(),
      onToggleToolRack: vi.fn(),
      onChooseTool: vi.fn(),
      onTemplateInsertModeChange: vi.fn(),
      onInsertTemplate: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onUpdateToolbarHint: vi.fn(),
    });
    const ikBtnDisabled = findByTestId(disabledRail, 'tool-rack-btn-bone-ik');
    expect(ikBtnDisabled).toBeDefined();
    expect(ikBtnDisabled?.props.disabled).toBe(true);
    expect(ikBtnDisabled?.props['aria-disabled']).toBe('true');

    // BoneCanvasOverlay renders IK Target handle & status badge when bone-ik is active
    const rig = makeChainRig([
      makeHingeBone('b0', null, 90),
      makeHingeBone('b1', 'b0', 90),
    ]);
    const ikRes = solveRigIk(rig, { endEffectorBoneId: 'b1', target: { x: 200, y: 190 } });
    const overlay = BoneCanvasOverlay({
      rigs: [rig],
      evaluatedRigs: null,
      canvasNodes: [],
      toolId: 'bone-ik',
      selectedRigId: rig.id,
      selectedBoneId: 'b1',
      reparentSourceBoneId: null,
      activePosesByRigId: { [rig.id]: ikRes.poses },
      draftCreateBone: null,
      hoveredBoneId: null,
      hoveredNodeId: null,
      ikFeedback: {
        rigId: rig.id,
        endEffectorBoneId: 'b1',
        target: ikRes.target,
        status: ikRes.status,
        errorPx: ikRes.errorPx,
        iterations: ikRes.iterations,
        chainBoneIds: ikRes.chainBoneIds,
        clampedBoneIds: ikRes.clampedBoneIds,
      },
      invZoom: 1,
      interactive: true,
    });
    expect(findByTestId(overlay, 'bone-ik-target-b1')).toBeDefined();
    const badge = findByTestId(overlay, 'bone-ik-status-badge');
    expect(badge).toBeDefined();
    expect(badge?.props['data-ik-status']).toBe('reached');
  });

  it('14. previews Page Rig IK, Component Master IK, and Component Instance IK with strict isolation & zero geometry mutation', () => {
    const project = createInitialProject('IK Isolation Project');
    const page = getActivePage(project);

    const pageArm: RectNode = {
      id: 'page-arm',
      type: 'rect',
      name: 'Page Arm',
      parentId: null,
      x: 100,
      y: 100,
      width: 90,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#38bdf8', stroke: '#ffffff', strokeWidth: 1 },
    };
    const pageRigCreated = createRigFromDrag({ x: 100, y: 112 }, { x: 190, y: 112 });
    const pageChildAdded = addBoneToHierarchy(pageRigCreated.rig, pageRigCreated.rootBoneId, 'child');
    const pageBound = bindNodeToBone(pageChildAdded.rig, pageChildAdded.boneId, pageArm);
    expect(pageBound.ok).toBe(true);
    const pageRig = pageBound.rig;

    // Component Master with its own independent 2-bone rig
    const compArm: RectNode = {
      id: 'comp-arm',
      type: 'rect',
      name: 'Comp Arm',
      parentId: null,
      x: 40,
      y: 40,
      width: 80,
      height: 20,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#f59e0b', stroke: '#ffffff', strokeWidth: 1 },
    };
    const compRigCreated = createRigFromDrag({ x: 40, y: 50 }, { x: 120, y: 50 });
    const compChildAdded = addBoneToHierarchy(compRigCreated.rig, compRigCreated.rootBoneId, 'child');
    const compBound = bindNodeToBone(compChildAdded.rig, compChildAdded.boneId, compArm);
    expect(compBound.ok).toBe(true);
    const compRig = compBound.rig;

    const component: ComponentDefinition = {
      id: 'comp-ik-1',
      name: 'IK Robot Arm',
      document: {
        id: 'comp-doc-ik-1',
        name: 'IK Robot Arm',
        width: 320,
        height: 240,
        background: '#111827',
        nodes: [compArm],
        rigs: [compRig],
      },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const instanceA: ComponentInstanceNode = {
      id: 'inst-a',
      type: 'component-instance',
      name: 'Robot A',
      parentId: null,
      componentId: component.id,
      x: 400,
      y: 120,
      width: 320,
      height: 240,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    };
    const instanceB: ComponentInstanceNode = {
      id: 'inst-b',
      type: 'component-instance',
      name: 'Robot B',
      parentId: null,
      componentId: component.id,
      x: 400,
      y: 400,
      width: 320,
      height: 240,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    };

    const pageDoc = {
      ...page.document,
      nodes: [pageArm, instanceA, instanceB],
      rigs: [pageRig],
    };
    const pageArmSnapshot = JSON.stringify(pageArm);
    const compArmSnapshot = JSON.stringify(compArm);

    // 1. Solve Page Rig IK -> evaluates Page Rig only without mutating AST/Rest Pose
    const pageIk = solveRigIk(pageRig, {
      endEffectorBoneId: pageChildAdded.boneId,
      target: { x: 180, y: 210 },
    });
    expect(pageIk.status).toBe('reached');
    const pageEval = evaluateDocumentRigsFk(pageDoc, { [pageRig.id]: pageIk.poses });
    expect(pageEval.poseLayers.some((layer) => Boolean(layer.poses['page-arm']))).toBe(true);
    expect(Math.abs(pageEval.poseLayers[0]?.poses['page-arm']?.rotation ?? 0)).toBeGreaterThan(1);

    // 2. Solve Component Master IK -> evaluates Component Master document without leaking to Page Rig
    const compMasterIk = solveRigIk(compRig, {
      endEffectorBoneId: compChildAdded.boneId,
      target: { x: 110, y: 140 },
    });
    expect(compMasterIk.status).toBe('reached');
    const compEval = evaluateDocumentRigsFk(component.document, {
      [compRig.id]: compMasterIk.poses,
    });
    expect(compEval.poseLayers.some((layer) => Boolean(layer.poses['comp-arm']))).toBe(true);
    expect(compEval.poseLayers.some((layer) => Boolean(layer.poses['page-arm']))).toBe(false);

    // 3. Solve isolated Component Instance A IK vs untouched Instance B
    const instAIk = solveRigIk(compRig, {
      endEffectorBoneId: compChildAdded.boneId,
      target: { x: 95, y: 155 },
    });
    const instAEval = evaluateComponentInstanceRigsFk(component, 'inst-a', {
      [compRig.id]: instAIk.poses,
    });
    const instBEval = evaluateComponentInstanceRigsFk(component, 'inst-b', {});
    const instAArmPose = instAEval.poseLayers[0]?.poses['inst-a__comp-arm'];
    const instBArmPose = instBEval.poseLayers[0]?.poses['inst-b__comp-arm'];
    expect(instAArmPose).toBeDefined();
    expect(Math.abs(instAArmPose?.rotation ?? 0)).toBeGreaterThan(1);
    expect(instBArmPose?.rotation ?? 0).toBeCloseTo(0, 4);
    expect(instAEval.poseLayers[0]?.poses['inst-b__comp-arm']).toBeUndefined();

    // Zero design geometry mutation
    expect(JSON.stringify(pageArm)).toBe(pageArmSnapshot);
    expect(JSON.stringify(compArm)).toBe(compArmSnapshot);
  });

  it('15. records IK chain pose into AnimationClip.boneTracks, supports Undo/Redo, persists .flop JSON/ZIP & IndexedDB-safe roundtrip, and keeps HTML/React export green', () => {
    const baseProject = createInitialProject('IK Timeline Persistence');
    const store = createCanonicalEditorStore(createEditorState(baseProject));
    const client = createMainCanvasCommandClient(store);

    const page = getActivePage(store.getSnapshot().editorState.project);
    const armNode: RectNode = {
      id: 'ik-arm-rect',
      type: 'rect',
      name: 'Arm',
      parentId: null,
      x: 120,
      y: 120,
      width: 90,
      height: 24,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#22c55e', stroke: '#ffffff', strokeWidth: 1 },
    };
    client.createNodes([armNode], 'Create arm rect');

    const createdRig = createRigFromDrag({ x: 120, y: 132 }, { x: 210, y: 132 });
    const withChild = addBoneToHierarchy(createdRig.rig, createdRig.rootBoneId, 'child');
    const bound = bindNodeToBone(withChild.rig, withChild.boneId, armNode);
    expect(bound.ok).toBe(true);
    const rig = bound.rig;
    const restPoseSnapshot = JSON.stringify(rig.bones.map((b) => b.restPose));

    client.createRig(rig, 'Create 2-bone IK rig');

    // Solve IK at t = 600ms
    const ikSolve = solveRigIk(rig, {
      endEffectorBoneId: withChild.boneId,
      target: { x: 190, y: 240 },
    });
    expect(ikSolve.status).toBe('reached');

    // Record keyframe at 0ms (rest) and 600ms (IK solved chain pose) via recordRigPoseSnapshotInClip
    let clip = createAnimationClip({
      pageId: page.id,
      name: 'IK Reach Clip',
      durationMs: 1200,
    });
    clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
    clip = recordRigPoseSnapshotInClip(clip, rig, 600, { [rig.id]: ikSolve.poses } as DocumentRigPoseInput);

    const createClipRes = client.createAnimationClip(clip, 'Record IK keyframes');
    expect(createClipRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations).toHaveLength(1);

    // Evaluate clip at 600ms -> matches IK solved end effector target
    const evaluatedAt600 = evaluateClipBonePosesAtTime(clip, 600);
    const fkAt600 = evaluateRigFk(rig, evaluatedAt600[rig.id]);
    expect(
      Math.hypot(
        fkAt600.bonesById[withChild.boneId].tailX - 190,
        fkAt600.bonesById[withChild.boneId].tailY - 240,
      ),
    ).toBeLessThanOrEqual(0.5);

    // Evaluate full document playback at 300ms (midpoint interpolation)
    const activeDoc = getActivePage(store.getSnapshot().editorState.project).document;
    const midEval = evaluateDocumentWithRigsAtTime(activeDoc, [clip], 300);
    const midArm = midEval.document.nodes.find((n) => n.id === armNode.id)!;
    expect(Math.abs(midArm.rotation)).toBeGreaterThan(1);

    // Component Master clip & instance playback isolation
    const comp: ComponentDefinition = {
      id: 'comp-ik-clip',
      name: 'Comp IK Clip',
      document: {
        id: 'comp-ik-clip-doc',
        name: 'Comp IK Clip',
        width: 300,
        height: 240,
        background: '#111827',
        nodes: [armNode],
        rigs: [rig],
      },
      animations: [clip],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const bufferProj = createComponentCanvasBufferProject(comp);
    expect(bufferProj.animations?.[0].boneTracks).toEqual(clip.boneTracks);
    const updatedIkSolve = solveRigIk(rig, {
      endEffectorBoneId: withChild.boneId,
      target: { x: 175, y: 255 },
    });
    const editedClip = recordRigPoseSnapshotInClip(
      bufferProj.animations![0],
      rig,
      900,
      { [rig.id]: updatedIkSolve.poses } as DocumentRigPoseInput,
    );
    const syncSession = createComponentCanvasSyncSession(comp);
    const syncAction = createComponentCanvasSyncAction(
      comp,
      bufferProj.pages[0].document,
      syncSession,
      [editedClip],
    );
    expect(syncAction?.animations?.[0].boneTracks).toEqual(editedClip.boneTracks);

    const instPlayback = evaluateComponentInstanceWithRigsAtTime(comp, 'inst-ik-1', 600);
    const instArmAt600 = instPlayback.document.nodes.find((n) => n.id === armNode.id)!;
    expect(Math.abs(instArmAt600.rotation)).toBeGreaterThan(1);

    // Undo / Redo clip recording cleanly
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations ?? []).toHaveLength(0);
    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations).toHaveLength(1);

    // Rest pose & canonical design node geometry remain untouched
    const savedProject = store.getSnapshot().editorState.project;
    const savedPage = getActivePage(savedProject);
    expect(JSON.stringify(savedPage.document.rigs?.[0].bones.map((b) => b.restPose))).toBe(restPoseSnapshot);
    const savedArm = savedPage.document.nodes.find((n) => n.id === armNode.id)!;
    expect({ x: savedArm.x, y: savedArm.y, rotation: savedArm.rotation }).toEqual({
      x: 120,
      y: 120,
      rotation: 0,
    });

    // Validation + .flop JSON & ZIP archive roundtrip (same schema v2, zero new format)
    expect(validateProject(savedProject).ok).toBe(true);
    const jsonText = serializeProjectToFlopJson(savedProject);
    const parsedJson = parseProjectJsonSafe(jsonText);
    expect(validateProject(parsedJson).ok).toBe(true);
    expect((parsedJson as typeof savedProject).animations?.[0].boneTracks).toEqual(clip.boneTracks);

    const zipBytes = serializeProjectToFlopZip(savedProject);
    const parsedZip = parseFlopZipArchive(zipBytes);
    expect(parsedZip.animations?.[0].boneTracks).toEqual(clip.boneTracks);

    // Export non-regression (HTML/CSS + React compiler remain clean on projects with IK-recorded boneTracks)
    const htmlOut = compilePageHtmlCss(savedProject, savedPage);
    expect(htmlOut.htmlFile.content.length).toBeGreaterThan(0);
    expect(htmlOut.cssFile.content.length).toBeGreaterThan(0);

    const reactFiles = compileReactProjectFiles(savedProject);
    expect(reactFiles.length).toBeGreaterThan(0);
    expect(reactFiles.some((f) => f.path.endsWith('App.tsx'))).toBe(true);
  });
});
