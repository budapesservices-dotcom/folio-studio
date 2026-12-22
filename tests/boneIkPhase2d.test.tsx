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
import { CodeWorkspacePanel } from '../src/app/workspace/CodeWorkspacePanel';
import { MotionExportModal } from '../src/app/workspace/MotionExportModal';
import { ToolRail } from '../src/app/workspace/ToolRail';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DocumentRigPoseInput,
  GroupNode,
  RectNode,
  RigBone,
  RigDefinition,
  RigPoseMap,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import { serializeDocumentToSvgString } from '../src/app/visualExport';
import {
  BONE_ANIMATION_EXPORT_CAPABILITIES,
  buildNodeSvgSmilAnimationsForClips,
  compilePageAnimationsCss,
  createAnimationClip,
  evaluateClipBonePosesAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
  exportScopeContainsBoneAnimation,
  recordRigPoseSnapshotInClip,
  resolveBoneAnimationExportWarning,
} from '../src/engines/animation';
import {
  MOTION_EXPORT_FORMATS,
  buildMotionClipJson,
  resolveActiveExportPageClips,
} from '../src/engines/animation/videoExport';
import { BoneCanvasOverlay } from '../src/engines/canvas/BoneCanvasOverlay';
import { Canvas } from '../src/engines/canvas/Canvas';
import { preloadCanvasRigInteractionsRuntime } from '../src/engines/canvas/useCanvasRigInteractions';
import type { CanvasToolId } from '../src/core/tools/operationContract';
import {
  ANIMATION_TOOL_GROUPS,
  findStudioToolByShortcut,
  getStudioToolGroupsForWorkspace,
  isToolAvailableInWorkspace,
} from '../src/engines/canvas/tools/studioRegistry';
import { getStudioTool } from './support/studioToolRegistry';
import { getAnimationToolDispatchSpec } from '../src/engines/canvas/tools/animation-tools';
import { buildLivePreviewHtml, compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { RUNTIME_FEATURE_PARITY_MATRIX } from '../src/engines/prototype/parity';
import {
  MAX_SAFE_IK_COORD,
  addBoneToHierarchy,
  bindNodeToBone,
  createRigFkScratchBuffer,
  createRigFromDrag,
  evaluateComponentInstanceRigsFk,
  evaluateDocumentRigsFk,
  evaluateRigFk,
  getPreparedRig,
  solvePreparedRigIk,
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
      canUndo: false,
      canRedo: false,
      disabledToolIds: new Set(['bone-ik']),
      disabledToolReasons: { 'bone-ik': 'Select a bone in a valid rig to enable IK.' },
      onCloseTopMenus: vi.fn(),
      onToggleToolRack: vi.fn(),
      onChooseTool: vi.fn(),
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

  it('15. records IK chain pose into AnimationClip.boneTracks, supports Undo/Redo, persists .flop JSON/ZIP & IndexedDB-safe roundtrip, and keeps HTML/React export green', async () => {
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

    const zipBytes = await serializeProjectToFlopZip(savedProject);
    const parsedZip = await parseFlopZipArchive(zipBytes);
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

function assertIkResultStrictlyFinite(result: ReturnType<typeof solveRigIk>) {
  expect(Number.isFinite(result.errorPx)).toBe(true);
  expect(result.errorPx).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(result.iterations)).toBe(true);
  expect(Number.isFinite(result.target.x)).toBe(true);
  expect(Number.isFinite(result.target.y)).toBe(true);
  expect(Number.isFinite(result.endEffectorPosition.x)).toBe(true);
  expect(Number.isFinite(result.endEffectorPosition.y)).toBe(true);
  for (const pose of Object.values(result.poses)) {
    if (pose.rotationDeg !== undefined) expect(Number.isFinite(pose.rotationDeg)).toBe(true);
    if (pose.translateX !== undefined) expect(Number.isFinite(pose.translateX)).toBe(true);
    if (pose.translateY !== undefined) expect(Number.isFinite(pose.translateY)).toBe(true);
    if (pose.slide !== undefined) expect(Number.isFinite(pose.slide)).toBe(true);
    if (pose.stretch !== undefined) expect(Number.isFinite(pose.stretch)).toBe(true);
    if (pose.squashStrength !== undefined) expect(Number.isFinite(pose.squashStrength)).toBe(true);
  }
}

describe('Phase 2D.1 — P0 IK Numeric Overflow & Degenerate Geometry Reliability', () => {
  it('16. rejects Number.MAX_VALUE targets as invalid numeric-overflow (never false reached / error 0)', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 80),
      makeHingeBone('b1', 'b0', 80),
    ]);

    const extremeTargets = [
      { x: Number.MAX_VALUE, y: Number.MAX_VALUE },
      { x: -Number.MAX_VALUE, y: Number.MAX_VALUE },
      { x: Number.MAX_VALUE, y: -Number.MAX_VALUE },
      { x: Number.MAX_VALUE, y: 100 },
      { x: 100, y: Number.MAX_VALUE },
    ];

    for (const target of extremeTargets) {
      const res = solveRigIk(rig, { endEffectorBoneId: 'b1', target });
      expect(res.status).toBe('invalid');
      expect(res.valid).toBe(false);
      expect(res.status).not.toBe('reached');
      expect(res.errorPx).toBeGreaterThan(0);
      expect(res.diagnostics.some((d) => d.code === 'numeric-overflow')).toBe(true);
      assertIkResultStrictlyFinite(res);
    }
  });

  it('17. rejects distance/coordinate overflow outside safe bounds and extreme PreparedRig coordinates', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 90),
      makeHingeBone('b1', 'b0', 90),
    ]);

    // Target just outside MAX_SAFE_IK_COORD
    const outOfRange = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: MAX_SAFE_IK_COORD + 10, y: 100 },
    });
    expect(outOfRange.status).toBe('invalid');
    expect(outOfRange.valid).toBe(false);
    expect(outOfRange.errorPx).toBeGreaterThan(0);
    expect(outOfRange.diagnostics.some((d) => d.code === 'numeric-overflow')).toBe(true);
    assertIkResultStrictlyFinite(outOfRange);

    // Manually overflowed PreparedRig coordinates (where dx/dy or Math.hypot would overflow to Infinity)
    const prepared = getPreparedRig(rig);
    const overflowedPrepared = {
      ...prepared,
      restX: new Float64Array([-1e308, 0]),
      restLength: new Float64Array([1e308, 90]),
    };
    const overflowFkRes = solvePreparedRigIk(overflowedPrepared, {
      endEffectorBoneId: 'b1',
      target: { x: 100, y: 100 },
    });
    expect(overflowFkRes.status).toBe('invalid');
    expect(overflowFkRes.valid).toBe(false);
    expect(overflowFkRes.status).not.toBe('reached');
    expect(overflowFkRes.errorPx).toBeGreaterThan(0);
    expect(overflowFkRes.diagnostics.some((d) => d.code === 'numeric-overflow')).toBe(true);
    assertIkResultStrictlyFinite(overflowFkRes);
  });

  it('18. handles very far targets inside safe bounds as unreachable with finite positive error', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 80),
      makeHingeBone('b1', 'b0', 80),
    ]);
    const res = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: 500_000, y: 500_000 },
    });
    expect(res.valid).toBe(true);
    expect(res.status).toBe('unreachable');
    expect(res.errorPx).toBeGreaterThan(500_000);
    assertIkResultStrictlyFinite(res);

    // Verify authoritative FK agrees with reported errorPx
    const fk = evaluateRigFk(rig, res.poses);
    const actualErr = Math.hypot(
      500_000 - fk.bonesById.b1.tailX,
      500_000 - fk.bonesById.b1.tailY,
    );
    expect(res.errorPx).toBeCloseTo(actualErr, 2);
  });

  it('19. handles target exactly on pivot and zero / near-zero bone lengths without NaN or Infinity', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 80),
      makeHingeBone('b1', 'b0', 80),
    ]);
    const onPivot = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: 100, y: 100 },
    });
    expect(onPivot.valid).toBe(true);
    expect(['reached', 'clamped', 'unreachable']).toContain(onPivot.status);
    assertIkResultStrictlyFinite(onPivot);

    const zeroLenRig = makeChainRig([
      makeHingeBone('b0', null, 0),
      makeHingeBone('b1', 'b0', 0),
    ]);
    const zeroRes = solveRigIk(zeroLenRig, {
      endEffectorBoneId: 'b1',
      target: { x: 180, y: 180 },
    });
    expect(zeroRes.valid).toBe(false);
    expect(zeroRes.status).toBe('invalid');
    expect(zeroRes.status).not.toBe('reached');
    assertIkResultStrictlyFinite(zeroRes);

    const nearZeroRig = makeChainRig([
      makeHingeBone('b0', null, 1e-9),
      makeHingeBone('b1', 'b0', 1e-9),
    ]);
    const nearZeroRes = solveRigIk(nearZeroRig, {
      endEffectorBoneId: 'b1',
      target: { x: 150, y: 150 },
    });
    expect(nearZeroRes.valid).toBe(true);
    expect(nearZeroRes.status).toBe('unreachable');
    assertIkResultStrictlyFinite(nearZeroRes);
  });

  it('20. handles poses and scales at validation boundaries and non-finite FK outputs safely', () => {
    const b0 = makeHingeBone(
      'b0',
      null,
      80,
      { minRotationDeg: -360, maxRotationDeg: 360 },
      { rigid: true, stretch: true, squashStretch: true },
    );
    b0.restPose.scaleX = 10;
    b0.restPose.scaleY = 10;
    const b1 = makeHingeBone(
      'b1',
      'b0',
      80,
      { minRotationDeg: -360, maxRotationDeg: 360 },
      { rigid: true, stretch: true, squashStretch: true },
    );
    b1.restPose.scaleX = 0.05;
    b1.restPose.scaleY = 0.05;
    const rig = makeChainRig([b0, b1]);

    const boundaryPoses: RigPoseMap = {
      b0: { rotationDeg: 360, stretch: 4, squashStrength: 2, translateX: 500, translateY: -500 },
      b1: { rotationDeg: -360, stretch: 0.25, squashStrength: 0 },
    };
    const boundaryRes = solveRigIk(rig, {
      endEffectorBoneId: 'b1',
      target: { x: 240, y: 160 },
      initialPoses: boundaryPoses,
    });
    expect(boundaryRes.valid).toBe(true);
    assertIkResultStrictlyFinite(boundaryRes);
    if (boundaryRes.status === 'reached') {
      const fk = evaluateRigFk(rig, boundaryRes.poses);
      expect(Math.hypot(240 - fk.bonesById.b1.tailX, 160 - fk.bonesById.b1.tailY)).toBeLessThanOrEqual(0.5);
    }

    // FK producing non-finite values via NaN / Infinity in PreparedRig
    const prepared = getPreparedRig(rig);
    const nanPrepared = {
      ...prepared,
      restX: new Float64Array([Number.NaN, 0]),
    };
    const nanFkRes = solvePreparedRigIk(nanPrepared, {
      endEffectorBoneId: 'b1',
      target: { x: 180, y: 140 },
    });
    expect(nanFkRes.status).toBe('invalid');
    expect(nanFkRes.valid).toBe(false);
    expect(nanFkRes.diagnostics.some((d) => d.code === 'numeric-overflow')).toBe(true);
    assertIkResultStrictlyFinite(nanFkRes);

    const infScalePrepared = {
      ...prepared,
      restScaleX: new Float64Array([1e308, 1e308]),
    };
    const infScaleRes = solvePreparedRigIk(infScalePrepared, {
      endEffectorBoneId: 'b1',
      target: { x: 180, y: 140 },
    });
    expect(infScaleRes.status).toBe('invalid');
    expect(infScaleRes.valid).toBe(false);
    expect(infScaleRes.diagnostics.some((d) => d.code === 'numeric-overflow')).toBe(true);
    assertIkResultStrictlyFinite(infScaleRes);
  });

  it('21. guarantees invalid inputs NEVER return reached and always report finite diagnostics', () => {
    const rig = makeChainRig([
      makeHingeBone('b0', null, 80),
      makeHingeBone('b1', 'b0', 80),
    ]);
    const cyclicRig = makeChainRig([
      makeHingeBone('b0', 'b1', 80),
      makeHingeBone('b1', 'b0', 80),
    ]);

    const cases = [
      solveRigIk(null, { endEffectorBoneId: 'b1', target: { x: 100, y: 100 } }),
      solveRigIk(rig, { endEffectorBoneId: 'missing', target: { x: 100, y: 100 } }),
      solveRigIk(rig, { endEffectorBoneId: 'b1', target: { x: Number.NaN, y: 100 } }),
      solveRigIk(rig, { endEffectorBoneId: 'b1', target: { x: Number.POSITIVE_INFINITY, y: 100 } }),
      solveRigIk(rig, { endEffectorBoneId: 'b1', target: { x: 100, y: Number.NEGATIVE_INFINITY } }),
      solveRigIk(rig, { endEffectorBoneId: 'b1', target: { x: Number.MAX_VALUE, y: Number.MAX_VALUE } }),
      solveRigIk(cyclicRig, { endEffectorBoneId: 'b1', target: { x: 180, y: 140 } }),
    ];

    for (const res of cases) {
      expect(res.status).toBe('invalid');
      expect(res.valid).toBe(false);
      expect(res.status).not.toBe('reached');
      expect(res.diagnostics.length).toBeGreaterThan(0);
      assertIkResultStrictlyFinite(res);
    }
  });
});

describe('Phase 2D.1 — P1 Bone Animation Export Capability Audit & Proof', () => {
  it('22. truthfully declares bone animation support across parity matrix and motion export formats', () => {
    const boneParity = RUNTIME_FEATURE_PARITY_MATRIX.find((entry) => entry.feature === 'motion.bone-animation');
    expect(boneParity).toBeDefined();
    expect(boneParity?.headless).toBe('full');
    expect(boneParity?.livePreview).toBe('full');
    expect(boneParity?.reactCodegen).toBe('full');

    const byTarget = Object.fromEntries(BONE_ANIMATION_EXPORT_CAPABILITIES.map((c) => [c.target, c.support]));
    expect(byTarget['video-gif-png-sequence']).toBe('full');
    expect(byTarget['motion-json']).toBe('partial');
    expect(byTarget['animated-svg']).toBe('partial');
    expect(byTarget['live-preview']).toBe('full');
    expect(byTarget['html-css']).toBe('full');
    expect(byTarget['react-tsx']).toBe('full');

    const formatMap = Object.fromEntries(MOTION_EXPORT_FORMATS.map((f) => [f.id, f.boneAnimationSupport]));
    expect(formatMap.mp4).toBe('full');
    expect(formatMap.mov).toBe('full');
    expect(formatMap.webm).toBe('full');
    expect(formatMap.gif).toBe('full');
    expect(formatMap['png-sequence']).toBe('full');
    expect(formatMap.json).toBe('partial');
    expect(formatMap.svg).toBe('partial');
    expect(formatMap.html5).toBe('full');
    expect(formatMap.css).toBe('unsupported');
  });

  it('23. proves Video/GIF/PNG Sequence reflect Page Rig & Component Instance boneTracks while export gaps are explicitly scoped', () => {
    const baseProject = createInitialProject('Bone Export Audit');
    const page = getActivePage(baseProject);

    const pageArm: RectNode = {
      id: 'export-page-arm',
      type: 'rect',
      name: 'Export Page Arm',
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
    const pageRigBuilt = createRigFromDrag({ x: 100, y: 112 }, { x: 190, y: 112 });
    const pageChild = addBoneToHierarchy(pageRigBuilt.rig, pageRigBuilt.rootBoneId, 'child');
    const pageBound = bindNodeToBone(pageChild.rig, pageChild.boneId, pageArm);
    expect(pageBound.ok).toBe(true);
    const pageRig = pageBound.rig;
    const pageIk = solveRigIk(pageRig, {
      endEffectorBoneId: pageChild.boneId,
      target: { x: 175, y: 220 },
    });
    expect(pageIk.status).toBe('reached');

    let pageBoneClip = createAnimationClip({
      pageId: page.id,
      name: 'Page Bone Only Clip',
      durationMs: 1000,
    });
    pageBoneClip = recordRigPoseSnapshotInClip(pageBoneClip, pageRig, 0, {});
    pageBoneClip = recordRigPoseSnapshotInClip(pageBoneClip, pageRig, 600, {
      [pageRig.id]: pageIk.poses,
    } as DocumentRigPoseInput);

    // Component Master with its own bone-only clip + Component Instance placed on Page
    const compArm: RectNode = {
      id: 'export-comp-arm',
      type: 'rect',
      name: 'Export Comp Arm',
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
    const compRigBuilt = createRigFromDrag({ x: 40, y: 50 }, { x: 120, y: 50 });
    const compChild = addBoneToHierarchy(compRigBuilt.rig, compRigBuilt.rootBoneId, 'child');
    const compBound = bindNodeToBone(compChild.rig, compChild.boneId, compArm);
    expect(compBound.ok).toBe(true);
    const compRig = compBound.rig;
    const compIk = solveRigIk(compRig, {
      endEffectorBoneId: compChild.boneId,
      target: { x: 95, y: 155 },
    });
    expect(compIk.status).toBe('reached');

    let compBoneClip = createAnimationClip({
      pageId: 'comp-doc-export',
      name: 'Comp Bone Only Clip',
      durationMs: 1000,
    });
    compBoneClip = recordRigPoseSnapshotInClip(compBoneClip, compRig, 0, {});
    compBoneClip = recordRigPoseSnapshotInClip(compBoneClip, compRig, 600, {
      [compRig.id]: compIk.poses,
    } as DocumentRigPoseInput);

    const component: ComponentDefinition = {
      id: 'comp-export-audit',
      name: 'Export Audit Comp',
      document: {
        id: 'comp-doc-export',
        name: 'Export Audit Comp',
        width: 280,
        height: 220,
        background: '#111827',
        nodes: [compArm],
        rigs: [compRig],
      },
      animations: [compBoneClip],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const compInstance: ComponentInstanceNode = {
      id: 'inst-export-1',
      type: 'component-instance',
      name: 'Export Comp Instance',
      parentId: null,
      componentId: component.id,
      x: 360,
      y: 80,
      width: 280,
      height: 220,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    };

    const project = {
      ...baseProject,
      components: [component],
      animations: [pageBoneClip],
      pages: baseProject.pages.map((p) =>
        p.id === page.id
          ? {
              ...p,
              document: {
                ...p.document,
                nodes: [pageArm, compInstance],
                rigs: [pageRig],
              },
            }
          : p,
      ),
    };
    const activePage = getActivePage(project);

    // 1. Video / GIF / PNG Sequence frame pipeline: resolveActiveExportPageClips + evaluateDocumentWithRigsAtTime + serializeDocumentToSvgString
    const activeClips = resolveActiveExportPageClips(project, activePage, pageBoneClip);
    expect(activeClips.map((c) => c.id)).toContain(pageBoneClip.id);

    const eval0 = evaluateDocumentWithRigsAtTime(activePage.document, activeClips, 0);
    const eval600 = evaluateDocumentWithRigsAtTime(activePage.document, activeClips, 600);
    const arm0 = eval0.document.nodes.find((n) => n.id === pageArm.id)!;
    const arm600 = eval600.document.nodes.find((n) => n.id === pageArm.id)!;
    expect(Math.abs(arm600.rotation - arm0.rotation)).toBeGreaterThan(5);

    const frameSvg0 = serializeDocumentToSvgString(eval0.document, project.components, {
      rasterizeSafe: true,
      animationTimeMs: 0,
    });
    const frameSvg600 = serializeDocumentToSvgString(eval600.document, project.components, {
      rasterizeSafe: true,
      animationTimeMs: 600,
    });
    // Both Page Rig arm AND Component Instance arm genuinely change rendered SVG geometry between t=0 and t=600
    expect(frameSvg600).not.toBe(frameSvg0);
    expect(frameSvg600).toContain('rotate(');

    // Also prove Component Instance alone changes SVG between t=0 and t=600 when Page has no rigs
    const instanceOnlyDoc = { ...activePage.document, nodes: [compInstance], rigs: [] };
    const instSvg0 = serializeDocumentToSvgString(instanceOnlyDoc, project.components, {
      rasterizeSafe: true,
      animationTimeMs: 0,
    });
    const instSvg600 = serializeDocumentToSvgString(instanceOnlyDoc, project.components, {
      rasterizeSafe: true,
      animationTimeMs: 600,
    });
    expect(instSvg600).not.toBe(instSvg0);
    expect(instSvg600).toContain('rotate(');

    // 2. Motion JSON (partial): preserves raw boneTracks keyframes
    const jsonPayload = JSON.parse(buildMotionClipJson(project, activePage, pageBoneClip));
    expect(jsonPayload.clip?.boneTracks?.length).toBe(2);

    // 3. The legacy node-only bundle does not emit Bone Rig; the document SVG exporter has a dedicated partial Page Path SMIL pass.
    const smilBundle = buildNodeSvgSmilAnimationsForClips(pageArm, [pageBoneClip]);
    expect(smilBundle === null || (!smilBundle.wrapperSmilMarkup && !smilBundle.shapeSmilMarkup && !smilBundle.morphSmil)).toBe(true);

    // 4. Pure CSS @keyframes remains unsupported, while HTML/CSS bundle & Live Preview now emit the zero-eval Bone Rig FK runtime
    const animCss = compilePageAnimationsCss(project, activePage);
    expect(animCss.trim()).toBe('');
    const htmlCss = compilePageHtmlCss(project, activePage);
    expect(htmlCss.cssFile.content).not.toContain('boneTracks');
    expect(htmlCss.boneRigScriptFile).toBeDefined();
    expect(htmlCss.boneRigScriptFile?.content).toContain('__FOLIO_BONE_RIG__');
    expect(htmlCss.htmlFile.content).toContain('scripts/folio-bone-rig-');
    const previewHtml = buildLivePreviewHtml(project, { pageId: activePage.id });
    expect(previewHtml).toContain('__FOLIO_BONE_RIG__');
    expect(previewHtml).toContain('boneTracks');

    // 5. React TSX emits typed `useFolioBoneRig` hook and binds FOLIO_BONE_RIGS on the page
    const reactFiles = compileReactProjectFiles(project);
    expect(reactFiles.length).toBeGreaterThan(0);
    expect(reactFiles.some((f) => f.path === 'src/motion/useFolioBoneRig.ts')).toBe(true);
    expect(reactFiles.some((f) => f.content.includes('useFolioBoneRig(FOLIO_BONE_RIGS)'))).toBe(true);
  });

  it('24. accurately detects export bone animation scope across autoplay clips, top-level/Group/nested Component Instances, unused components, onCanvas, and playback rules', () => {
    const base = createInitialProject('Bone Export Scope Closure');
    const page = getActivePage(base);

    const makeBoneRigClip = (ownerId: string, name: string, autoplay: boolean) => {
      const rigBuilt = createRigFromDrag({ x: 20, y: 20 }, { x: 100, y: 20 });
      const child = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child');
      let clip = createAnimationClip({ pageId: ownerId, name, durationMs: 1000, autoplay });
      clip = recordRigPoseSnapshotInClip(clip, child.rig, 0, {});
      clip = recordRigPoseSnapshotInClip(clip, child.rig, 500, {
        [child.rig.id]: { [child.rig.rootBoneId]: { rotationDeg: 35 } },
      } as DocumentRigPoseInput);
      return { rig: child.rig, clip };
    };

    // Case A: Selected clip has NO boneTracks, while another autoplay page clip DOES have boneTracks
    const selectedNonBoneClip = createAnimationClip({
      pageId: page.id,
      name: 'Opacity Only',
      durationMs: 800,
      autoplay: false,
    });
    const autoplayBone = makeBoneRigClip(page.id, 'Autoplay Page Bones', true);
    const nonAutoplayBone = makeBoneRigClip(page.id, 'Manual Only Page Bones', false);

    const projAutoplayPage = {
      ...base,
      animations: [selectedNonBoneClip, autoplayBone.clip],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, rigs: [autoplayBone.rig] } } : p,
      ),
    };
    const activeAutoplayPage = getActivePage(projAutoplayPage);
    // Video, HTML5, React TSX, and Live Preview formats MUST NOT show unsupported warning
    for (const fullFmt of ['mp4', 'mov', 'webm', 'gif', 'png-sequence', 'html5', 'react-tsx', 'live-preview'] as const) {
      expect(resolveBoneAnimationExportWarning(projAutoplayPage, activeAutoplayPage, selectedNonBoneClip, fullFmt)).toBeNull();
    }
    // Animated SVG supports one Page Path Skinning clip partially; pure CSS @keyframes remains unsupported.
    const svgWarning = resolveBoneAnimationExportWarning(projAutoplayPage, activeAutoplayPage, selectedNonBoneClip, 'svg');
    expect(svgWarning).not.toBeNull();
    expect(svgWarning?.support).toBe('partial');
    expect(svgWarning?.scope.pageClipIds).toEqual([autoplayBone.clip.id]);
    const cssWarning = resolveBoneAnimationExportWarning(projAutoplayPage, activeAutoplayPage, selectedNonBoneClip, 'css');
    expect(cssWarning?.support).toBe('unsupported');
    // JSON exports ONLY selectedClip (which has no boneTracks) -> no warning
    expect(resolveBoneAnimationExportWarning(projAutoplayPage, activeAutoplayPage, selectedNonBoneClip, 'json')).toBeNull();
    // JSON with selected bone clip -> partial warning
    expect(resolveBoneAnimationExportWarning(projAutoplayPage, activeAutoplayPage, autoplayBone.clip, 'json')?.support).toBe('partial');

    // Non-autoplay unselected page bone clip does NOT enter export -> no warning
    const projManualOnly = {
      ...base,
      animations: [selectedNonBoneClip, nonAutoplayBone.clip],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, rigs: [nonAutoplayBone.rig] } } : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projManualOnly, getActivePage(projManualOnly), selectedNonBoneClip, 'svg')).toBeNull();

    // Shared inner bone component (passive single clip -> effectiveAutoplay = true)
    const innerBone = makeBoneRigClip('comp-doc-inner', 'Inner Rig Wave', false);
    const innerComp: ComponentDefinition = {
      id: 'comp-inner-bone',
      name: 'Inner Bone Comp',
      document: {
        id: 'comp-doc-inner',
        name: 'Inner Bone Comp',
        width: 160,
        height: 120,
        background: '#111827',
        nodes: [],
        rigs: [innerBone.rig],
      },
      animations: [innerBone.clip],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    // Unused component with bone animation MUST NOT trigger any warning
    const projUnusedComp = { ...base, components: [innerComp] };
    expect(exportScopeContainsBoneAnimation(projUnusedComp, getActivePage(projUnusedComp), null, 'svg').hasBoneAnimation).toBe(false);
    expect(resolveBoneAnimationExportWarning(projUnusedComp, getActivePage(projUnusedComp), null, 'react-tsx')).toBeNull();

    // Case B: Top-level Component Instance with bone animation
    const topInst: ComponentInstanceNode = {
      id: 'inst-top',
      type: 'component-instance',
      name: 'Top Instance',
      parentId: null,
      componentId: innerComp.id,
      x: 40,
      y: 40,
      width: 160,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    };
    const projTopInst = {
      ...base,
      components: [innerComp],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, nodes: [topInst] } } : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'svg')?.support).toBe('partial');
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'css')?.support).toBe('unsupported');
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'html5')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'react-tsx')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'live-preview')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projTopInst, getActivePage(projTopInst), null, 'mp4')).toBeNull();

    // Respects onCanvas === false on instance
    const projOffCanvasInst = {
      ...base,
      components: [innerComp],
      pages: base.pages.map((p) =>
        p.id === page.id
          ? { ...p, document: { ...p.document, nodes: [{ ...topInst, onCanvas: false }] } }
          : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projOffCanvasInst, getActivePage(projOffCanvasInst), null, 'svg')).toBeNull();

    // Respects logic-controlled component playback policy (nodeLogicEnabled + autoplay: false -> not auto-playing)
    const logicComp: ComponentDefinition = { ...innerComp, id: 'comp-logic-bone', nodeLogicEnabled: true };
    const projLogicNonAutoplay = {
      ...base,
      components: [logicComp],
      pages: base.pages.map((p) =>
        p.id === page.id
          ? { ...p, document: { ...p.document, nodes: [{ ...topInst, componentId: logicComp.id }] } }
          : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projLogicNonAutoplay, getActivePage(projLogicNonAutoplay), null, 'svg')).toBeNull();

    // Case C: Component Instance inside a Group (on-canvas Group triggers; off-canvas Group does NOT trigger)
    const groupNode: GroupNode = {
      id: 'grp-bone-holder',
      type: 'group',
      name: 'Character Group',
      parentId: null,
      x: 20,
      y: 20,
      width: 240,
      height: 200,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const groupedInst: ComponentInstanceNode = { ...topInst, id: 'inst-in-group', parentId: groupNode.id };
    const projGrouped = {
      ...base,
      components: [innerComp],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, nodes: [groupNode, groupedInst] } } : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projGrouped, getActivePage(projGrouped), null, 'svg')?.support).toBe('partial');
    expect(resolveBoneAnimationExportWarning(projGrouped, getActivePage(projGrouped), null, 'css')?.support).toBe('unsupported');
    expect(resolveBoneAnimationExportWarning(projGrouped, getActivePage(projGrouped), null, 'react-tsx')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projGrouped, getActivePage(projGrouped), null, 'mp4')).toBeNull();

    const projOffCanvasGroup = {
      ...base,
      components: [innerComp],
      pages: base.pages.map((p) =>
        p.id === page.id
          ? { ...p, document: { ...p.document, nodes: [{ ...groupNode, onCanvas: false }, groupedInst] } }
          : p,
      ),
    };
    expect(resolveBoneAnimationExportWarning(projOffCanvasGroup, getActivePage(projOffCanvasGroup), null, 'svg')).toBeNull();

    // Case D: Nested Component Instance (Outer Component -> Group -> Inner Component with boneTracks) + anti-cycle safety
    const nestedInnerInst: ComponentInstanceNode = {
      ...topInst,
      id: 'inst-nested-inner',
      parentId: 'outer-inner-grp',
    };
    const outerInnerGrp: GroupNode = { ...groupNode, id: 'outer-inner-grp', parentId: null };
    const outerComp: ComponentDefinition = {
      id: 'comp-outer-wrapper',
      name: 'Outer Wrapper',
      document: {
        id: 'comp-doc-outer',
        name: 'Outer Wrapper',
        width: 320,
        height: 240,
        background: '#111827',
        nodes: [outerInnerGrp, nestedInnerInst],
      },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const outerInstOnPage: ComponentInstanceNode = {
      ...topInst,
      id: 'inst-outer-on-page',
      componentId: outerComp.id,
      parentId: groupNode.id,
    };
    const projNested = {
      ...base,
      components: [outerComp, innerComp],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, nodes: [groupNode, outerInstOnPage] } } : p,
      ),
    };
    const nestedScope = exportScopeContainsBoneAnimation(projNested, getActivePage(projNested), null, 'svg');
    expect(nestedScope.hasBoneAnimation).toBe(true);
    expect(nestedScope.componentInstanceClipIds.length).toBe(1);
    expect(resolveBoneAnimationExportWarning(projNested, getActivePage(projNested), null, 'svg')?.support).toBe('partial');
    expect(resolveBoneAnimationExportWarning(projNested, getActivePage(projNested), null, 'css')?.support).toBe('unsupported');
    expect(resolveBoneAnimationExportWarning(projNested, getActivePage(projNested), null, 'html5')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projNested, getActivePage(projNested), null, 'react-tsx')).toBeNull();
    expect(resolveBoneAnimationExportWarning(projNested, getActivePage(projNested), null, 'mp4')).toBeNull();

    // Anti-cycle safety: cyclic Component A -> Component B -> Component A terminates cleanly without throwing
    const cyclicA: ComponentDefinition = {
      id: 'comp-cyc-a',
      name: 'Cyclic A',
      document: {
        id: 'doc-cyc-a',
        name: 'Cyclic A',
        width: 100,
        height: 100,
        background: '#000',
        nodes: [{ ...topInst, id: 'ref-b', componentId: 'comp-cyc-b' }],
      },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const cyclicB: ComponentDefinition = {
      id: 'comp-cyc-b',
      name: 'Cyclic B',
      document: {
        id: 'doc-cyc-b',
        name: 'Cyclic B',
        width: 100,
        height: 100,
        background: '#000',
        nodes: [{ ...topInst, id: 'ref-a', componentId: 'comp-cyc-a' }],
      },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const projCyclic = {
      ...base,
      components: [cyclicA, cyclicB],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, nodes: [{ ...topInst, componentId: 'comp-cyc-a' }] } } : p,
      ),
    };
    expect(exportScopeContainsBoneAnimation(projCyclic, getActivePage(projCyclic), null, 'svg').hasBoneAnimation).toBe(false);
  });

  it('25. renders bone capability notice in MotionExportModal & CodeWorkspacePanel only for unsupported/partial formats with active bone content', () => {
    const base = createInitialProject('Modal Warning UI Check');
    const page = getActivePage(base);
    const rigBuilt = createRigFromDrag({ x: 20, y: 20 }, { x: 100, y: 20 });
    const child = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child');
    let boneClip = createAnimationClip({ pageId: page.id, name: 'Autoplay Bones', durationMs: 1000, autoplay: true });
    boneClip = recordRigPoseSnapshotInClip(boneClip, child.rig, 0, {});
    boneClip = recordRigPoseSnapshotInClip(boneClip, child.rig, 500, {
      [child.rig.id]: { [child.rig.rootBoneId]: { rotationDeg: 40 } },
    } as DocumentRigPoseInput);
    const nonBoneClip = createAnimationClip({ pageId: page.id, name: 'Selected Plain', durationMs: 800, autoplay: false });

    const proj = {
      ...base,
      animations: [nonBoneClip, boneClip],
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, rigs: [child.rig] } } : p,
      ),
    };
    const activePage = getActivePage(proj);

    // Default MotionExportModal format is 'mp4' (full support) -> NO warning rendered
    const modalMp4 = MotionExportModal({
      project: proj,
      activePage,
      pageClips: [nonBoneClip, boneClip],
      activeClip: nonBoneClip,
      onClose: vi.fn(),
    });
    expect(findByTestId(modalMp4, 'motion-export-bone-capability-note')).toBeUndefined();

    // Mock useState to select format = 'svg' while activeClip is nonBoneClip (autoplay boneClip still enters export!)
    let stateCall = 0;
    hookMocks.useState.mockImplementationOnce((init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, vi.fn()])
      .mockImplementationOnce(() => ['svg', vi.fn()]);
    stateCall += 1;
    expect(stateCall).toBe(1);
    const modalSvg = MotionExportModal({
      project: proj,
      activePage,
      pageClips: [nonBoneClip, boneClip],
      activeClip: nonBoneClip,
      onClose: vi.fn(),
    });
    const svgNote = findByTestId(modalSvg, 'motion-export-bone-capability-note');
    expect(svgNote).toBeDefined();
    expect(svgNote?.props['data-bone-support']).toBe('partial');

    // React TSX & Live Preview now fully support Bone Rig FK -> resolveBoneAnimationExportWarning returns null
    expect(resolveBoneAnimationExportWarning(proj, activePage, null, 'react-tsx')).toBeNull();
    expect(resolveBoneAnimationExportWarning(proj, activePage, null, 'live-preview')).toBeNull();
    // CodeWorkspacePanel still renders code-workspace-bone-capability-note for the unsupported CSS target.
    const cssWarning = resolveBoneAnimationExportWarning(proj, activePage, null, 'css');
    expect(cssWarning?.support).toBe('unsupported');
    const codePanel = CodeWorkspacePanel({
      open: true,
      projectName: proj.metadata.name,
      pages: proj.pages,
      themes: [],
      viewMode: 'code',
      outputTarget: 'react',
      compiled: {
        target: 'react',
        activePageId: activePage.id,
        activeThemeId: 'default',
        files: [],
        summary: { totalFiles: 0, generatedCount: 0, mappedCount: 0, customCount: 0, extensionCount: 0, mappedNodeCount: 0 },
      },
      selectedFile: null,
      previewHtml: '',
      previewPageId: activePage.id,
      previewThemeId: 'default',
      previewBreakpoint: 'desktop',
      includeCustomScripts: false,
      refreshNonce: 0,
      mappedTargetNodeId: null,
      mappedTargetNode: null,
      previewPageNodes: activePage.document.nodes,
      mappedFeedback: null,
      boneExportWarning: cssWarning,
      onClose: vi.fn(),
      onChangeViewMode: vi.fn(),
      onChangeOutputTarget: vi.fn(),
      onSelectFile: vi.fn(),
      onSelectPreviewPage: vi.fn(),
      onSelectPreviewTheme: vi.fn(),
      onSelectPreviewBreakpoint: vi.fn(),
      onToggleCustomScripts: vi.fn(),
      onSelectMappedNode: vi.fn(),
      onRefreshPreview: vi.fn(),
      onApplyMappedPatch: vi.fn(),
      onAddCustomModule: vi.fn(),
      onAddNodeExtension: vi.fn(),
      onUpdateModuleContent: vi.fn(),
      onDeleteModule: vi.fn(),
      onFocusNodeInCanvas: vi.fn(),
      onCopySelectedFile: vi.fn(),
      onDownloadPreviewHtml: vi.fn(),
    });
    const warningNote = findByTestId(codePanel, 'code-workspace-bone-capability-note');
    expect(warningNote).toBeDefined();
    expect(warningNote?.props['data-bone-support']).toBe('unsupported');
  });
});

describe('Phase 2D.1 — Component Master E2E Closure: Canvas Preact Effect Timing Protection', () => {
  interface HookSlot {
    value: unknown;
    deps?: readonly unknown[];
    cleanup?: (() => void) | void;
  }

  function createPreactTimingCanvasHarness() {
    const slots: HookSlot[] = [];
    let cursor = 0;
    let pendingLayoutEffects: Array<{ slot: HookSlot; effect: () => (() => void) | void }> = [];
    let pendingDeferredEffects: Array<{ slot: HookSlot; effect: () => (() => void) | void }> = [];

    const depsChanged = (prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean => {
      if (!prev || !next) return true;
      if (prev.length !== next.length) return true;
      for (let i = 0; i < next.length; i += 1) {
        if (!Object.is(prev[i], next[i])) return true;
      }
      return false;
    };

    const prevImpls = {
      useState: hookMocks.useState.getMockImplementation(),
      useRef: hookMocks.useRef.getMockImplementation(),
      useMemo: hookMocks.useMemo.getMockImplementation(),
      useCallback: hookMocks.useCallback.getMockImplementation(),
      useLayoutEffect: hookMocks.useLayoutEffect.getMockImplementation(),
      useEffect: hookMocks.useEffect.getMockImplementation(),
    };

    hookMocks.useState.mockImplementation((initial: unknown) => {
      const idx = cursor++;
      if (!slots[idx]) {
        slots[idx] = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
        };
      }
      const slot = slots[idx];
      const setState = (next: unknown) => {
        slot.value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slot.value) : next;
      };
      return [slot.value, setState];
    });

    hookMocks.useRef.mockImplementation((initial: unknown) => {
      const idx = cursor++;
      if (!slots[idx]) {
        slots[idx] = { value: { current: initial } };
      }
      return slots[idx].value as { current: unknown };
    });

    hookMocks.useMemo.mockImplementation((factory: () => unknown, deps?: readonly unknown[]) => {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { value: factory(), deps };
      }
      return slots[idx].value;
    });

    hookMocks.useCallback.mockImplementation((fn: unknown, deps?: readonly unknown[]) => {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        slots[idx] = { value: fn, deps };
      }
      return slots[idx].value;
    });

    hookMocks.useLayoutEffect.mockImplementation((effect: () => (() => void) | void, deps?: readonly unknown[]) => {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        const slot: HookSlot = prev ? { ...prev, deps } : { value: null, deps };
        slots[idx] = slot;
        pendingLayoutEffects.push({ slot, effect });
      }
    });

    hookMocks.useEffect.mockImplementation((effect: () => (() => void) | void, deps?: readonly unknown[]) => {
      const idx = cursor++;
      const prev = slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        const slot: HookSlot = prev ? { ...prev, deps } : { value: null, deps };
        slots[idx] = slot;
        pendingDeferredEffects.push({ slot, effect });
      }
    });

    const render = (props: Parameters<typeof Canvas>[0]) => {
      cursor = 0;
      const vnode = Canvas(props);
      // Preact executes useLayoutEffect synchronously during commitRoot, BEFORE paint or user input.
      const layoutQueue = pendingLayoutEffects;
      pendingLayoutEffects = [];
      for (const item of layoutQueue) {
        if (typeof item.slot.cleanup === 'function') item.slot.cleanup();
        item.slot.cleanup = item.effect();
      }
      const svgNode = flattenVNodes(vnode).find((node) => node.type === 'svg' && node.props?.['data-tool'] !== undefined);
      if (!svgNode) throw new Error('Expected Canvas SVG root vnode');
      return {
        vnode,
        svgNode,
        onPointerDown: svgNode.props.onPointerDown as (e: unknown) => void,
        onPointerMove: svgNode.props.onPointerMove as (e: unknown) => void,
        onPointerUp: svgNode.props.onPointerUp as (e: unknown) => void,
        onLostPointerCapture: svgNode.props.onLostPointerCapture as (e: unknown) => void,
      };
    };

    const flushDeferredUseEffects = () => {
      // Simulates Preact afterPaint (rAF + setTimeout(0)) firing asynchronously AFTER pointerdown has begun.
      const deferredQueue = pendingDeferredEffects;
      pendingDeferredEffects = [];
      for (const item of deferredQueue) {
        try {
          if (typeof item.slot.cleanup === 'function') item.slot.cleanup();
          item.slot.cleanup = item.effect();
        } catch {
          // Ignore browser-only window listeners when running under Node test env.
        }
      }
    };

    const restore = () => {
      if (prevImpls.useState) hookMocks.useState.mockImplementation(prevImpls.useState);
      if (prevImpls.useRef) hookMocks.useRef.mockImplementation(prevImpls.useRef);
      if (prevImpls.useMemo) hookMocks.useMemo.mockImplementation(prevImpls.useMemo);
      if (prevImpls.useCallback) hookMocks.useCallback.mockImplementation(prevImpls.useCallback);
      if (prevImpls.useLayoutEffect) hookMocks.useLayoutEffect.mockImplementation(prevImpls.useLayoutEffect);
      if (prevImpls.useEffect) hookMocks.useEffect.mockImplementation(prevImpls.useEffect);
    };

    return { render, flushDeferredUseEffects, restore };
  }

  function makeSyntheticPointerEvent(
    width: number,
    height: number,
    clientX: number,
    clientY: number,
    opts?: {
      pointerId?: number;
      handleKind?: string;
      rigId?: string;
      boneId?: string;
    },
  ) {
    const attrs: Record<string, string | undefined> = {
      'data-bone-handle': opts?.handleKind,
      'data-rig-id': opts?.rigId,
      'data-bone-id': opts?.boneId,
    };
    const fakeHandle = opts?.handleKind
      ? {
          getAttribute: (name: string) => attrs[name] ?? null,
        }
      : null;
    const target = {
      closest: (selector: string) => (selector === '[data-bone-handle]' ? fakeHandle : null),
      getAttribute: (name: string) => attrs[name] ?? null,
    };
    const captured = new Set<number>();
    const currentTarget = {
      getScreenCTM: () => null,
      viewBox: { baseVal: { x: 0, y: 0, width, height } },
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height, right: width, bottom: height }),
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    };
    return {
      button: 0,
      pointerId: opts?.pointerId ?? 7,
      clientX,
      clientY,
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      target,
      currentTarget,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
  }

  it('26. preserves bone-create and bone-pose drags when input starts immediately after tool switch before Preact deferred useEffect flushes, while synchronously rolling back mid-drag IK tool switch', async () => {
    const harness = createPreactTimingCanvasHarness();
    try {
      const compDoc = {
        id: 'comp-doc-race-guard',
        name: 'Race Guard Component',
        width: 400,
        height: 300,
        background: '#111827',
        nodes: [] as RectNode[],
        rigs: [] as RigDefinition[],
      };

      const onCreateBoneFromDrag = vi.fn();
      const onUpdateRig = vi.fn();
      const onUpdateLiveBonePose = vi.fn();
      const onUpdateLiveRigPose = vi.fn();
      const onUpdateIkFeedback = vi.fn();
      const onSelectBone = vi.fn();

      const buildCanvasProps = (toolId: CanvasToolId, rigs: RigDefinition[], selectedRigId: string | null, selectedBoneId: string | null, active = true) => ({
        document: { ...compDoc, rigs },
        selectedNodeIds: [] as string[],
        toolId,
        workspace: 'component' as const,
        zoom: 1,
        pan: { x: 0, y: 0 },
        onLayerDrop: vi.fn(),
        rigEditor: {
          active,
          rigs,
          evaluatedRigs: null,
          selectedRigId,
          selectedBoneId,
          reparentSourceBoneId: null,
          activePosesByRigId: {},
          onSelectBone,
          onCreateBoneFromDrag,
          onUpdateRig,
          onCycleBoneJoint: vi.fn(),
          onReparentBoneClick: vi.fn(),
          onBindNodeToSelectedBone: vi.fn(),
          onUnbindNodeOrBone: vi.fn(),
          onToggleRootAnchorPinned: vi.fn(),
          onUpdateLiveBonePose,
          onUpdateLiveRigPose,
          onUpdateIkFeedback,
        },
      });

      // Scenario A (CI Run #761 Failure #2): bone-select -> bone-create -> immediate pointerdown -> deferred useEffect flushes mid-drag -> pointermove -> pointerup creates root bone
      harness.render(buildCanvasProps('bone-select', [], null, null));
      harness.flushDeferredUseEffects();

      const createMounted = harness.render(buildCanvasProps('bone-create', [], null, null));
      const pointerDown = makeSyntheticPointerEvent(400, 300, 80, 120);
      createMounted.onPointerDown(pointerDown);
      expect(
        (pointerDown.currentTarget as { hasPointerCapture(id: number): boolean })
          .hasPointerCapture(pointerDown.pointerId),
      ).toBe(true);
      // Simulate Preact's async afterPaint useEffect firing mid-drag.
      harness.flushDeferredUseEffects();
      createMounted.onPointerMove(makeSyntheticPointerEvent(400, 300, 180, 120));
      createMounted.onPointerUp(makeSyntheticPointerEvent(400, 300, 180, 120));
      // Browsers dispatch lostpointercapture after pointerup; it must not discard
      // the queued sequence before the optional runtime chunk has completed loading.
      createMounted.onLostPointerCapture(makeSyntheticPointerEvent(400, 300, 180, 120));
      // The first input sequence is buffered and replayed once the lazy bridge is ready.
      await preloadCanvasRigInteractionsRuntime();
      expect(onCreateBoneFromDrag).toHaveBeenCalledTimes(1);

      // Scenario B (CI Run #761 Failure #1): bone-bind -> bone-pose -> immediate pointerdown on rotate handle -> deferred useEffect flushes mid-drag -> pointermove updates live pose
      const rigBuilt = createRigFromDrag({ x: 80, y: 120 }, { x: 180, y: 120 });
      const rigWithChild = addBoneToHierarchy(rigBuilt.rig, rigBuilt.rootBoneId, 'child');
      const compRig = rigWithChild.rig;

      harness.render(buildCanvasProps('bone-bind', [compRig], compRig.id, compRig.rootBoneId));
      harness.flushDeferredUseEffects();

      const poseMounted = harness.render(buildCanvasProps('bone-pose', [compRig], compRig.id, compRig.rootBoneId));
      poseMounted.onPointerDown(
        makeSyntheticPointerEvent(400, 300, 180, 120, {
          handleKind: 'rotate',
          rigId: compRig.id,
          boneId: compRig.rootBoneId,
        }),
      );
      harness.flushDeferredUseEffects();
      poseMounted.onPointerMove(makeSyntheticPointerEvent(400, 300, 180, 175));
      expect(onUpdateLiveBonePose).toHaveBeenCalled();
      poseMounted.onPointerUp(makeSyntheticPointerEvent(400, 300, 180, 175));

      // Scenario C (Rollback invariant): mid-drag bone-ik -> tool switch to bone-select MUST synchronously roll back inside useLayoutEffect (before deferred effects even run)
      const ikMounted = harness.render(buildCanvasProps('bone-ik', [compRig], compRig.id, rigWithChild.boneId));
      harness.flushDeferredUseEffects();
      ikMounted.onPointerDown(
        makeSyntheticPointerEvent(400, 300, 220, 120, {
          handleKind: 'ik-target',
          rigId: compRig.id,
          boneId: rigWithChild.boneId,
        }),
      );
      ikMounted.onPointerMove(makeSyntheticPointerEvent(400, 300, 180, 210));
      const poseCallsBeforeSwitch = onUpdateLiveRigPose.mock.calls.length;
      expect(poseCallsBeforeSwitch).toBeGreaterThan(0);

      // Switch tool mid-drag without calling pointerup -> synchronous useLayoutEffect rolls back immediately!
      harness.render(buildCanvasProps('bone-select', [compRig], compRig.id, rigWithChild.boneId));
      expect(onUpdateLiveRigPose.mock.calls.length).toBe(poseCallsBeforeSwitch + 1);
      expect(onUpdateLiveRigPose.mock.calls[poseCallsBeforeSwitch]).toEqual([compRig.id, {}]);
      expect(onUpdateIkFeedback).toHaveBeenLastCalledWith(null);
    } finally {
      harness.restore();
    }
  });
});


