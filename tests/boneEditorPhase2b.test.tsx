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

import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { ToolOptionsBar } from '../src/app/ToolOptionsBar';
import { BoneHierarchyPanel } from '../src/app/workspace/BoneHierarchyPanel';
import {
  BoneInspectorSection,
  InstanceRigPreviewSection,
} from '../src/app/workspace/BoneInspectorSection';
import { ToolRail } from '../src/app/workspace/ToolRail';
import {
  evaluateWorkspacePlaybackDocumentWithRigs,
} from '../src/app/workspace/useMotionPlayback';
import { createComponentInstance } from '../src/core/document/components';
import { createInitialProject } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  DocumentRigPoseInput,
  FolioDocument,
  RectNode,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
import {
  ANIMATION_CANVAS_TOOL_IDS,
  DEFAULT_CANVAS_TOOL_OPTIONS,
  DESIGN_CANVAS_TOOL_IDS,
  isAnimationCanvasToolId,
} from '../src/core/tools/operationContract';
import { evaluateComponentInstanceWithRigsAtTime } from '../src/engines/animation';
import { BoneCanvasOverlay } from '../src/engines/canvas/BoneCanvasOverlay';
import { ALL_ANIMATION_TOOLS } from '../src/engines/canvas/tools/animation-tools';
import {
  ANIMATION_TOOL_GROUPS,
  findStudioToolByShortcut,
  getStudioTool,
  getStudioToolGroupsForWorkspace,
  isToolAvailableInWorkspace,
} from '../src/engines/canvas/tools/studioRegistry';
import {
  addBoneToHierarchy,
  addBoneToRigFromDrag,
  bindNodeToBone,
  buildBoneHierarchyRows,
  canReparentBone,
  computeLiveBonePoseFromDrag,
  createRigFromDrag,
  deleteBoneSafely,
  evaluateRigFk,
  findMissingBoundNodeIds,
  getBoneDeletionImpact,
  hasNonRestPose,
  reparentBonePreserveRestPose,
  unbindAllNodesFromBone,
  unbindNodeFromRig,
  updateBoneFromEndpointDrag,
  updateBoneFromHeadDrag,
  updateBoneFromRotationDrag,
  updateBoneProperties,
  updateRigRootAnchor,
} from '../src/engines/rig';

function collectVNodes(node: unknown, out: VNode<Record<string, unknown>>[] = []): VNode<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const entry of node) collectVNodes(entry, out);
    return out;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if ('type' in vnode && 'props' in vnode) {
    out.push(vnode);
    const props = vnode.props;
    if (typeof vnode.type === 'function') {
      try {
        const rendered = (vnode.type as (p: Record<string, unknown>) => unknown)(props);
        collectVNodes(rendered, out);
      } catch {
        // Ignore memo/lazy wrappers that cannot be invoked directly
      }
    } else if (typeof vnode.type === 'object' && vnode.type !== null && 'type' in (vnode.type as object)) {
      const inner = (vnode.type as { type?: (p: Record<string, unknown>) => unknown }).type;
      if (typeof inner === 'function') {
        try {
          collectVNodes(inner(props), out);
        } catch {
          // Ignore wrapped render errors
        }
      }
    }
    if (props && 'children' in props) {
      collectVNodes(props.children, out);
    }
  }
  return out;
}

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  const vnode = node as VNode<Record<string, unknown>>;
  if ('type' in vnode && 'props' in vnode) {
    const parts: string[] = [];
    if (typeof vnode.type === 'function') {
      try {
        parts.push(collectText((vnode.type as (p: Record<string, unknown>) => unknown)(vnode.props)));
      } catch {
        // Ignore
      }
    } else if (typeof vnode.type === 'object' && vnode.type !== null && 'type' in (vnode.type as object)) {
      const inner = (vnode.type as { type?: (p: Record<string, unknown>) => unknown }).type;
      if (typeof inner === 'function') {
        try {
          parts.push(collectText(inner(vnode.props)));
        } catch {
          // Ignore
        }
      }
    }
    if (vnode.props && 'children' in vnode.props) {
      parts.push(collectText(vnode.props.children));
    }
    return parts.join(' ');
  }
  return '';
}

function findByTestId(tree: unknown, testId: string): VNode<Record<string, unknown>> | undefined {
  return collectVNodes(tree).find((n) => n.props?.['data-testid'] === testId);
}

function makeRect(id: string, x: number, y: number, width = 60, height = 30, rotation = 0): RectNode {
  return {
    id,
    type: 'rect',
    name: id,
    x,
    y,
    width,
    height,
    rotation,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#6366f1',
      stroke: 'transparent',
      strokeWidth: 0,
      radius: 4,
    },
  };
}

describe('Phase 2B — Contextual Tool Rack & Mode Isolation', () => {
  it('separates Design Mode and Animation Mode Tool Racks with all 10 required Animation tools', () => {
    const designGroups = getStudioToolGroupsForWorkspace('main', 'design');
    const animationGroups = getStudioToolGroupsForWorkspace('main', 'animation');
    const designToolIds = new Set(designGroups.flatMap((g) => g.tools));
    const animToolIds = new Set(animationGroups.flatMap((g) => g.tools));

    expect(animationGroups).toBe(ANIMATION_TOOL_GROUPS);
    expect(ANIMATION_CANVAS_TOOL_IDS).toHaveLength(9);
    expect(DESIGN_CANVAS_TOOL_IDS).toHaveLength(30);

    // Every required Animation tool + shared Pan/Zoom is present
    for (const id of [
      'bone-select',
      'bone-create',
      'bone-edit',
      'bone-joint',
      'bone-reparent',
      'bone-bind',
      'bone-unbind',
      'bone-pose',
      'bone-anchor',
      'hand',
      'scrubby-zoom',
    ] as const) {
      expect(animToolIds.has(id)).toBe(true);
      expect(isToolAvailableInWorkspace(id, 'main', 'animation')).toBe(true);
    }

    // Irrelevant Design tools are hidden in Animation Mode
    for (const designOnlyId of [
      'draw-rect',
      'draw-ellipse',
      'pen',
      'brush',
      'pencil',
      'eraser',
      'draw-text',
      'paint-bucket',
      'frame',
    ] as const) {
      expect(designToolIds.has(designOnlyId)).toBe(true);
      expect(animToolIds.has(designOnlyId)).toBe(false);
      expect(isToolAvailableInWorkspace(designOnlyId, 'main', 'animation')).toBe(false);
    }

    // Animation tools are not mixed into Design Mode Tool Rack
    for (const animOnlyId of ANIMATION_CANVAS_TOOL_IDS) {
      expect(designToolIds.has(animOnlyId)).toBe(false);
      expect(isAnimationCanvasToolId(animOnlyId)).toBe(true);
    }
  });

  it('resolves shortcuts strictly per active workspace mode without collisions', () => {
    // Same keys resolve to Design tools in Design Mode and Bone tools in Animation Mode
    expect(findStudioToolByShortcut('v', false, 'main', 'design')).toBe('select');
    expect(findStudioToolByShortcut('v', false, 'main', 'animation')).toBe('bone-select');

    expect(findStudioToolByShortcut('b', false, 'main', 'design')).toBe('brush');
    expect(findStudioToolByShortcut('b', false, 'main', 'animation')).toBe('bone-create');

    expect(findStudioToolByShortcut('e', false, 'main', 'design')).toBe('eraser');
    expect(findStudioToolByShortcut('e', false, 'main', 'animation')).toBe('bone-edit');

    expect(findStudioToolByShortcut('j', false, 'main', 'design')).toBe('paint-bucket');
    expect(findStudioToolByShortcut('j', false, 'main', 'animation')).toBe('bone-joint');

    expect(findStudioToolByShortcut('r', false, 'main', 'design')).toBe('draw-rect');
    expect(findStudioToolByShortcut('r', false, 'main', 'animation')).toBe('bone-reparent');

    expect(findStudioToolByShortcut('g', false, 'main', 'design')).toBe('draw-polygon');
    expect(findStudioToolByShortcut('g', false, 'main', 'animation')).toBe('bone-bind');

    expect(findStudioToolByShortcut('u', false, 'component', 'design')).toBe('curvature');
    expect(findStudioToolByShortcut('u', false, 'main', 'animation')).toBe('bone-unbind');

    expect(findStudioToolByShortcut('p', false, 'main', 'design')).toBe('pen');
    expect(findStudioToolByShortcut('p', false, 'main', 'animation')).toBe('bone-pose');

    expect(findStudioToolByShortcut('a', false, 'main', 'design')).toBe('direct-selection');
    expect(findStudioToolByShortcut('a', false, 'main', 'animation')).toBe('bone-anchor');

    // Shared Pan & Zoom work in both modes
    expect(findStudioToolByShortcut('h', false, 'main', 'design')).toBe('hand');
    expect(findStudioToolByShortcut('h', false, 'main', 'animation')).toBe('hand');
    expect(findStudioToolByShortcut('z', false, 'main', 'design')).toBe('scrubby-zoom');
    expect(findStudioToolByShortcut('z', false, 'main', 'animation')).toBe('scrubby-zoom');

    // Design-only shortcuts return null in Animation Mode
    expect(findStudioToolByShortcut('t', false, 'main', 'animation')).toBeNull();
    expect(findStudioToolByShortcut('o', false, 'main', 'animation')).toBeNull();
  });

  it('guarantees animation tool handlers are pure no-ops on design geometry', () => {
    expect(ALL_ANIMATION_TOOLS).toHaveLength(9);
    const dummyInput = {} as never;
    const dummyCtx = {} as never;
    for (const tool of ALL_ANIMATION_TOOLS) {
      expect(tool.onPointerDown(dummyInput, dummyCtx)).toEqual({});
      expect(tool.onPointerMove(dummyInput, dummyCtx)).toEqual({});
      expect(tool.onPointerUp(dummyInput, dummyCtx)).toEqual({});
      expect(tool.onPointerCancel(dummyInput, dummyCtx)).toEqual({});
      expect(tool.renderOverlay(dummyCtx)).toBeNull();
    }
  });

  it('ToolRail hides Templates & Color Swatches in Animation Mode and ToolOptionsBar hides Design Vector Craft', () => {
    const toolRailAnim = ToolRail({
      toolRailRef: { current: null },
      activeEditorId: 'main',
      workspaceMode: 'animation',
      activeCanvasToolId: 'bone-create',
      toolGroups: ANIMATION_TOOL_GROUPS,
      resolveTool: getStudioTool,
      toolRackOpen: null,
      templateInsertMode: 'nodes',
      canUndo: true,
      canRedo: false,
      colorSwatch: {
        fillColor: '#ffffff',
        strokeColor: '#000000',
        strokeWidth: 1,
        onChangeFill: vi.fn(),
        onChangeStroke: vi.fn(),
        onSwap: vi.fn(),
        onResetDefault: vi.fn(),
      },
      onCloseTopMenus: vi.fn(),
      onToggleToolRack: vi.fn(),
      onChooseTool: vi.fn(),
      onTemplateInsertModeChange: vi.fn(),
      onInsertTemplate: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onUpdateToolbarHint: vi.fn(),
    });

    const railNode = findByTestId(toolRailAnim, 'studio-tool-rail');
    expect(railNode?.props['data-tool-mode']).toBe('animation');
    expect(findByTestId(toolRailAnim, 'tool-rack-btn-bone-create')).toBeDefined();
    expect(findByTestId(toolRailAnim, 'tool-rack-btn-bone-pose')).toBeDefined();
    expect(findByTestId(toolRailAnim, 'tool-rack-btn-templates')).toBeUndefined();
    expect(findByTestId(toolRailAnim, 'tool-rail-swatch-dock')).toBeUndefined();

    const optionsBarAnim = ToolOptionsBar({
      workspace: 'main',
      toolId: 'bone-pose',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
      selectedNodes: [makeRect('r1', 10, 10), makeRect('r2', 80, 10)],
      onChangeOptions: vi.fn(),
      onPathfinder: vi.fn(),
      onConvertToPath: vi.fn(),
      onFlip: vi.fn(),
      onRotate90: vi.fn(),
      onSimplifyPath: vi.fn(),
      onTogglePathClosed: vi.fn(),
    });
    expect(findByTestId(optionsBarAnim, 'rig-tool-options-bar')).toBeDefined();
    expect(collectText(optionsBarAnim)).not.toContain('Unite');
    expect(collectText(optionsBarAnim)).toContain('Pose');
  });
});

describe('Phase 2B — Pure Rig Authoring, Hierarchy, Joint Types & Capabilities', () => {
  it('creates root and child bones using FOLIO native coordinates (+X right, +Y down, +deg clockwise)', () => {
    // Dragging straight down (+Y) yields +90° clockwise
    const { rig, rootBoneId } = createRigFromDrag(
      { x: 100, y: 120 },
      { x: 100, y: 220 },
      { rigId: 'rig-1', rootBoneId: 'root', name: 'Hero Rig', now: '2026-11-30T00:00:00.000Z' },
    );
    expect(rig.rootAnchor.x).toBe(100);
    expect(rig.rootAnchor.y).toBe(120);
    expect(rig.bones[0].restPose.length).toBeCloseTo(100, 3);
    expect(rig.bones[0].restPose.rotationDeg).toBeCloseTo(90, 3);

    const evalRoot = evaluateRigFk(rig);
    expect(evalRoot.bonesById[rootBoneId].headX).toBeCloseTo(100, 2);
    expect(evalRoot.bonesById[rootBoneId].headY).toBeCloseTo(120, 2);
    expect(evalRoot.bonesById[rootBoneId].tailX).toBeCloseTo(100, 2);
    expect(evalRoot.bonesById[rootBoneId].tailY).toBeCloseTo(220, 2);

    // Drag child bone from root tail (100, 220) to (180, 220) -> world angle 0°, local angle -90°
    const { rig: rigWithChild, boneId: childId } = addBoneToRigFromDrag(
      rig,
      { x: 100, y: 220 },
      { x: 180, y: 220 },
      { parentBoneId: rootBoneId, boneId: 'child', name: 'Forearm' },
    );
    const evalChild = evaluateRigFk(rigWithChild);
    expect(evalChild.bonesById[childId].headX).toBeCloseTo(100, 2);
    expect(evalChild.bonesById[childId].headY).toBeCloseTo(220, 2);
    expect(evalChild.bonesById[childId].tailX).toBeCloseTo(180, 2);
    expect(evalChild.bonesById[childId].tailY).toBeCloseTo(220, 2);
    expect(evalChild.bonesById[childId].worldRotationDeg).toBeCloseTo(0, 2);
  });

  it('edits rest length, rest rotation, head position, and root anchor cleanly', () => {
    const { rig, rootBoneId } = createRigFromDrag({ x: 50, y: 50 }, { x: 150, y: 50 }, { rootBoneId: 'root' });
    const resized = updateBoneFromEndpointDrag(rig, rootBoneId, { x: 50, y: 170 });
    expect(resized.bones[0].restPose.length).toBeCloseTo(120, 2);
    expect(resized.bones[0].restPose.rotationDeg).toBeCloseTo(90, 2);

    const rotatedOnly = updateBoneFromRotationDrag(resized, rootBoneId, { x: 150, y: 50 });
    expect(rotatedOnly.bones[0].restPose.length).toBeCloseTo(120, 2);
    expect(rotatedOnly.bones[0].restPose.rotationDeg).toBeCloseTo(0, 2);

    const movedHead = updateBoneFromHeadDrag(rotatedOnly, rootBoneId, { x: 200, y: 240 });
    expect(movedHead.rootAnchor.x).toBe(200);
    expect(movedHead.rootAnchor.y).toBe(240);

    const unpinned = updateRigRootAnchor(movedHead, { pinned: false, rotationDeg: 15 });
    expect(unpinned.rootAnchor.pinned).toBe(false);
    expect(unpinned.rootAnchor.rotationDeg).toBe(15);
  });

  it('reparents bones while preserving exact world rest pose and prevents cycles', () => {
    let { rig, rootBoneId } = createRigFromDrag({ x: 0, y: 0 }, { x: 100, y: 0 }, { rootBoneId: 'root' });
    const branchA = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 100, y: 80 }, { parentBoneId: rootBoneId, boneId: 'a', name: 'Branch A' });
    rig = branchA.rig;
    const branchB = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 180, y: 0 }, { parentBoneId: rootBoneId, boneId: 'b', name: 'Branch B' });
    rig = branchB.rig;
    const leaf = addBoneToRigFromDrag(rig, { x: 100, y: 80 }, { x: 160, y: 80 }, { parentBoneId: 'a', boneId: 'leaf', name: 'Leaf' });
    rig = leaf.rig;

    // Cycle check: 'a' cannot be reparented under its descendant 'leaf' or itself
    expect(canReparentBone(rig, 'a', 'leaf').ok).toBe(false);
    expect(canReparentBone(rig, 'a', 'a').ok).toBe(false);
    expect(canReparentBone(rig, 'root', 'a').ok).toBe(false);

    // Valid reparent: move 'leaf' from 'a' to 'b' while preserving world coordinates
    const beforeEval = evaluateRigFk(rig).bonesById['leaf'];
    const reparented = reparentBonePreserveRestPose(rig, 'leaf', 'b');
    expect(reparented.ok).toBe(true);
    const afterEval = evaluateRigFk(reparented.rig).bonesById['leaf'];
    expect(afterEval.headX).toBeCloseTo(beforeEval.headX, 1);
    expect(afterEval.headY).toBeCloseTo(beforeEval.headY, 1);
    expect(afterEval.tailX).toBeCloseTo(beforeEval.tailX, 1);
    expect(afterEval.tailY).toBeCloseTo(beforeEval.tailY, 1);
    expect(afterEval.worldRotationDeg).toBeCloseTo(beforeEval.worldRotationDeg, 1);
  });

  it('deletes bones safely (promotes children, promotes new root, cleans bindings, flags whole-rig deletion)', () => {
    let { rig } = createRigFromDrag({ x: 0, y: 0 }, { x: 100, y: 0 }, { rootBoneId: 'root' });
    rig = addBoneToHierarchy(rig, 'root', 'child', { name: 'Mid' }).rig;
    const midId = rig.bones[1].id;
    rig = addBoneToHierarchy(rig, midId, 'child', { name: 'Tip' }).rig;
    const tipId = rig.bones[2].id;
    rig = bindNodeToBone(rig, midId, makeRect('arm', 120, 0)).rig;

    const impact = getBoneDeletionImpact(rig, midId, 'reparent-children');
    expect(impact.affectedChildrenCount).toBe(1);
    expect(impact.affectedBindingCount).toBe(1);
    expect(impact.deletesWholeRig).toBe(false);

    // Delete middle bone -> Tip promoted to Root, Mid binding cleaned up
    const delMid = deleteBoneSafely(rig, midId, 'reparent-children');
    expect(delMid.deleteRig).toBe(false);
    expect(delMid.removedBindingIds).toHaveLength(1);
    expect(delMid.nextRig?.bones).toHaveLength(2);
    expect(delMid.nextRig?.bones.find((b) => b.id === tipId)?.parentBoneId).toBe('root');
    expect(delMid.nextRig?.bindings).toHaveLength(0);

    // Delete root bone while Tip remains -> Tip promoted to root
    const delRoot = deleteBoneSafely(delMid.nextRig!, 'root', 'reparent-children');
    expect(delRoot.deleteRig).toBe(false);
    expect(delRoot.nextRig?.rootBoneId).toBe(tipId);
    expect(delRoot.nextRig?.bones).toHaveLength(1);

    // Delete last remaining bone -> signals whole rig deletion
    const delLast = deleteBoneSafely(delRoot.nextRig!, tipId, 'reparent-children');
    expect(delLast.deleteRig).toBe(true);
    expect(delLast.nextRig).toBeNull();
  });

  it('enforces distinct live FK behavior across Fixed, Hinge, Slider, Free joints & active capabilities', () => {
    let { rig } = createRigFromDrag({ x: 0, y: 0 }, { x: 100, y: 0 }, { rootBoneId: 'root', jointType: 'hinge' });
    rig = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 180, y: 0 }, { parentBoneId: 'root', boneId: 'fixed-b', jointType: 'fixed' }).rig;
    rig = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 180, y: 0 }, { parentBoneId: 'root', boneId: 'hinge-b', jointType: 'hinge' }).rig;
    rig = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 180, y: 0 }, { parentBoneId: 'root', boneId: 'slider-b', jointType: 'slider' }).rig;
    rig = addBoneToRigFromDrag(rig, { x: 100, y: 0 }, { x: 180, y: 0 }, { parentBoneId: 'root', boneId: 'free-b', jointType: 'free' }).rig;

    // Configure custom limits and custom slider axis (vertical Y slider) + stretch capability on hinge-b
    rig = updateBoneProperties(rig, 'hinge-b', {
      limits: { minRotationDeg: -30, maxRotationDeg: 45, minStretch: 0.5, maxStretch: 1.8 },
      capabilities: { squashStretch: true },
    });
    rig = updateBoneProperties(rig, 'slider-b', {
      joint: { type: 'slider', sliderAxis: { x: 0, y: 1 } },
      limits: { minTranslate: -40, maxTranslate: 40 },
    });
    rig = updateBoneProperties(rig, 'free-b', {
      limits: { minRotationDeg: -60, maxRotationDeg: 60, minTranslateX: -50, maxTranslateX: 50, minTranslateY: -25, maxTranslateY: 25 },
    });

    // Roadmap capabilities must never be enabled by updateBoneProperties
    const hingeBone = rig.bones.find((b) => b.id === 'hinge-b')!;
    expect(hingeBone.capabilities.squashStretch).toBe(true);
    expect(hingeBone.capabilities.rigid).toBeUndefined();
    expect(hingeBone.capabilities.elasticSpring).toBeUndefined();
    expect(hingeBone.capabilities.segmentedChain).toBeUndefined();

    const restEval = evaluateRigFk(rig);

    // 1. Fixed joint rejects local pose drag completely
    const fixedPose = computeLiveBonePoseFromDrag(
      rig,
      restEval,
      'fixed-b',
      'rotate',
      { x: 100, y: 100 },
      { x: 180, y: 0 },
      undefined,
    );
    expect(fixedPose).toEqual({});

    // 2. Hinge joint clamps rotation to [-30, 45] and stretches when squashStretch is active
    const hingePose = computeLiveBonePoseFromDrag(
      rig,
      restEval,
      'hinge-b',
      'rotate',
      { x: 100, y: 100 }, // +90° requested -> clamped to +45°
      { x: 180, y: 0 },
      undefined,
    );
    expect(hingePose.rotationDeg).toBe(45);
    const hingeStretchPose = computeLiveBonePoseFromDrag(
      rig,
      restEval,
      'hinge-b',
      'stretch',
      { x: 300, y: 0 }, // 200px / 80px = 2.5 -> clamped to 1.8
      { x: 180, y: 0 },
      hingePose,
    );
    expect(hingeStretchPose.stretch).toBe(1.8);

    // 3. Slider joint slides along its custom local Y axis via `pose.slide` (NEVER rotates like Hinge)
    const sliderPose = computeLiveBonePoseFromDrag(
      rig,
      restEval,
      'slider-b',
      'rotate', // even if dragged on rotate handle, slider translates along axis!
      { x: 180, y: 100 }, // +100px along Y -> clamped to +40px
      { x: 180, y: 0 },
      undefined,
    );
    expect(sliderPose.slide).toBe(40);
    expect(sliderPose.rotationDeg).toBeUndefined();

    // 4. Free joint translates X/Y within limits AND rotates within limits
    const freeTrans = computeLiveBonePoseFromDrag(
      rig,
      restEval,
      'free-b',
      'translate',
      { x: 260, y: -90 }, // dx=+80 -> +50, dy=-90 -> -25
      { x: 180, y: 0 },
      undefined,
    );
    expect(freeTrans.translateX).toBe(50);
    expect(freeTrans.translateY).toBe(-25);

    // Verify FK evaluator produces matching world transforms for all 4 joints
    const posedEval = evaluateRigFk(rig, {
      root: { rotationDeg: 10 },
      'fixed-b': { rotationDeg: 90 }, // fixed ignores local rotation, inherits root's +10°
      'hinge-b': hingeStretchPose,
      'slider-b': sliderPose,
      'free-b': { ...freeTrans, rotationDeg: 30 },
    });
    expect(posedEval.bonesById['fixed-b'].worldRotationDeg).toBeCloseTo(10, 2);
    expect(posedEval.bonesById['hinge-b'].worldRotationDeg).toBeCloseTo(55, 2);
    expect(posedEval.bonesById['hinge-b'].effectiveLength).toBeCloseTo(80 * 1.8, 1);
    expect(posedEval.bonesById['slider-b'].worldRotationDeg).toBeCloseTo(10, 2);
    expect(posedEval.bonesById['free-b'].worldRotationDeg).toBeCloseTo(40, 2);
  });

  it('binds, rebinds without duplicates, unbinds, detects missing nodes, and supports single-pass evaluation', () => {
    let { rig } = createRigFromDrag({ x: 100, y: 100 }, { x: 200, y: 100 }, { rigId: 'r1', rootBoneId: 'b1' });
    rig = addBoneToHierarchy(rig, 'b1', 'child', { name: 'Child' }).rig;
    const childId = rig.bones[1].id;
    const rectA = makeRect('rect-a', 140, 85, 50, 30);
    const rectB = makeRect('rect-b', 220, 85, 40, 30);

    const bind1 = bindNodeToBone(rig, 'b1', rectA);
    expect(bind1.ok).toBe(true);
    expect(bind1.replacedPrevious).toBe(false);
    rig = bind1.rig;

    // Rebinding same node to child bone replaces previous binding (zero duplicates)
    const bind2 = bindNodeToBone(rig, childId, rectA);
    expect(bind2.ok).toBe(true);
    expect(bind2.replacedPrevious).toBe(true);
    expect(bind2.rig.bindings).toHaveLength(1);
    expect(bind2.rig.bindings[0].boneId).toBe(childId);
    rig = bind2.rig;

    rig = bindNodeToBone(rig, 'b1', rectB).rig;
    expect(rig.bindings).toHaveLength(2);
    expect(findMissingBoundNodeIds(rig, [rectA])).toEqual(['rect-b']);

    // Unbind one node, then unbind all from childId
    const u1 = unbindNodeFromRig(rig, 'rect-b');
    expect(u1.removed).toBe(true);
    expect(u1.rig.bindings).toHaveLength(1);
    const u2 = unbindAllNodesFromBone(u1.rig, childId);
    expect(u2.removedCount).toBe(1);
    expect(u2.rig.bindings).toHaveLength(0);

    // Single-pass playback bridge returns both composed document & evaluated rigs without mutating AST
    const doc: FolioDocument = {
      id: 'doc-rig-test',
      name: 'Rig Test Doc',
      width: 800,
      height: 600,
      background: '#ffffff',
      nodes: [rectA],
      rigs: [bind2.rig],
    };
    const livePoses: DocumentRigPoseInput = { r1: { b1: { rotationDeg: 90 } } };
    expect(hasNonRestPose(livePoses, 'r1')).toBe(true);
    expect(hasNonRestPose({}, 'r1')).toBe(false);

    const result = evaluateWorkspacePlaybackDocumentWithRigs({
      document: doc,
      activeClip: null,
      playheadMs: 0,
      isMotionSurfaceActive: false,
      isPlaying: false,
      previewActive: false,
      rigPosesByRigId: livePoses,
    });
    expect(result.rigs).not.toBeNull();
    expect(result.rigs?.results).toHaveLength(1);
    expect(result.document.nodes[0].rotation).toBeCloseTo(90, 2);
    // Original source AST node is completely untouched (non-destructive)
    expect(doc.nodes[0].rotation).toBe(0);

    // No-rig document with inactive playback returns exact reference (zero regression)
    const plainDoc: FolioDocument = {
      id: 'doc-plain',
      name: 'Plain Doc',
      width: 800,
      height: 600,
      background: '#fff',
      nodes: [rectA],
    };
    const plainResult = evaluateWorkspacePlaybackDocumentWithRigs({
      document: plainDoc,
      activeClip: null,
      playheadMs: 0,
      isMotionSurfaceActive: false,
      isPlaying: false,
      previewActive: false,
    });
    expect(plainResult.document).toBe(plainDoc);
    expect(plainResult.rigs).toBeNull();
  });

  it('aligns rotated slider drag projection, FK evaluation, and SVG rail/free-bounds guides in parent-local space', () => {
    // Parent bone rotated +30°; slider child has restPose.rotationDeg = 90° and parent-local sliderAxis = (1, 0)
    let { rig } = createRigFromDrag({ x: 0, y: 0 }, { x: 100, y: 0 }, { rigId: 'rot-rig', rootBoneId: 'root' });
    rig = updateBoneProperties(rig, 'root', { restPose: { rotationDeg: 30 } });
    rig = addBoneToRigFromDrag(
      rig,
      { x: 86.6, y: 50 },
      { x: 86.6, y: 130 },
      { parentBoneId: 'root', boneId: 'piston', jointType: 'slider', name: 'Rotated Piston' },
    ).rig;
    rig = updateBoneProperties(rig, 'piston', {
      joint: { type: 'slider', sliderAxis: { x: 1, y: 0 } },
      restPose: { rotationDeg: 90 },
      limits: { minTranslate: -50, maxTranslate: 50 },
    });
    rig = addBoneToRigFromDrag(
      rig,
      { x: 86.6, y: 50 },
      { x: 146.6, y: 50 },
      { parentBoneId: 'root', boneId: 'floater', jointType: 'free', name: 'Free Child' },
    ).rig;
    rig = updateBoneProperties(rig, 'floater', {
      limits: { minTranslateX: -20, maxTranslateX: 30, minTranslateY: -15, maxTranslateY: 25 },
    });

    const restEval = evaluateRigFk(rig);
    const parentRad = (30 * Math.PI) / 180;
    // Drag 40px strictly along parent-local +X axis (world angle 30°)
    const startPt = { x: restEval.bonesById['piston'].headX, y: restEval.bonesById['piston'].headY };
    const endPt = { x: startPt.x + 40 * Math.cos(parentRad), y: startPt.y + 40 * Math.sin(parentRad) };
    const draggedPose = computeLiveBonePoseFromDrag(rig, restEval, 'piston', 'translate', endPt, startPt, undefined);
    expect(draggedPose.slide).toBeCloseTo(40, 1);

    const posedEval = evaluateRigFk(rig, { piston: draggedPose });
    // Evaluated head must land exactly at endPt (collinear with drag!)
    expect(posedEval.bonesById['piston'].headX).toBeCloseTo(endPt.x, 1);
    expect(posedEval.bonesById['piston'].headY).toBeCloseTo(endPt.y, 1);

    // SVG overlay slider rail must lie along parentWorldRotDeg (30°) and pass through startPt -> endPt
    const overlaySlider = BoneCanvasOverlay({
      rigs: [rig],
      evaluatedRigs: null,
      canvasNodes: [],
      toolId: 'bone-pose',
      selectedRigId: rig.id,
      selectedBoneId: 'piston',
      reparentSourceBoneId: null,
      activePosesByRigId: { 'rot-rig': { piston: draggedPose } },
      draftCreateBone: null,
      hoveredBoneId: null,
      hoveredNodeId: null,
      invZoom: 1,
      interactive: true,
    });
    const railGroup = findByTestId(overlaySlider, 'bone-slider-rail-piston');
    expect(railGroup).toBeDefined();
    const railLines = collectVNodes(railGroup).filter((v) => v.type === 'line');
    const mainRail = railLines[0];
    const railDx = Number(mainRail.props.x2) - Number(mainRail.props.x1);
    const railDy = Number(mainRail.props.y2) - Number(mainRail.props.y1);
    const railAngleDeg = (Math.atan2(railDy, railDx) * 180) / Math.PI;
    expect(railAngleDeg).toBeCloseTo(30, 1);

    // SVG overlay free-joint bounds box must rotate with parentWorldRotDeg (30°)
    const overlayFree = BoneCanvasOverlay({
      rigs: [rig],
      evaluatedRigs: null,
      canvasNodes: [],
      toolId: 'bone-pose',
      selectedRigId: rig.id,
      selectedBoneId: 'floater',
      reparentSourceBoneId: null,
      activePosesByRigId: {},
      draftCreateBone: null,
      hoveredBoneId: null,
      hoveredNodeId: null,
      invZoom: 1,
      interactive: true,
    });
    const freeBounds = findByTestId(overlayFree, 'bone-free-bounds-floater');
    expect(freeBounds).toBeDefined();
    expect(String(freeBounds?.props.transform)).toContain('rotate(30 ');
  });
});

describe('Phase 2B — Native Commands, Delta History, Instance Isolation & .flop v2 Persistence', () => {
  it('commits rig.create, coalesced rig.update, node deletion cleanup, Undo/Redo, and .flop v2 round-trip', () => {
    const project = createInitialProject();
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const rect = makeRect('hero-arm', 140, 90, 80, 30);
    client.createNodes([rect]);

    const { rig, rootBoneId } = createRigFromDrag({ x: 100, y: 105 }, { x: 200, y: 105 }, { rigId: 'rig-hero', rootBoneId: 'bone-root' });
    client.createRig(rig);
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs).toHaveLength(1);

    // Coalesced updates merge into one undo step
    const resized1 = updateBoneFromEndpointDrag(rig, rootBoneId, { x: 220, y: 105 });
    const resized2 = updateBoneFromEndpointDrag(resized1, rootBoneId, { x: 250, y: 105 });
    client.updateRig(resized1, 'Resize bone', 'bone-drag:bone-root');
    client.updateRig(resized2, 'Resize bone', 'bone-drag:bone-root');
    client.commitEdit('Finish bone resize');

    // Bind hero-arm
    const boundRig = bindNodeToBone(resized2, rootBoneId, rect).rig;
    client.updateRig(boundRig, 'Bind hero-arm');
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bindings).toHaveLength(1);

    // Deleting bound node cleans up dangling binding cleanly
    client.deleteNodes(['hero-arm']);
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bindings).toHaveLength(0);

    // Undo restores node + binding; Undo again removes binding; Undo again restores original length
    client.undo();
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bindings).toHaveLength(1);
    client.undo();
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bindings).toHaveLength(0);
    client.undo();
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bones[0].restPose.length).toBeCloseTo(100, 2);

    // Redo restores resized + bound state
    client.redo();
    client.redo();
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bones[0].restPose.length).toBeCloseTo(150, 2);
    expect(getActivePage(store.getSnapshot().editorState.project).document.rigs?.[0].bindings).toHaveLength(1);

    // Validate & round-trip through .flop v2 zip container
    const finalProject = store.getSnapshot().editorState.project;
    expect(validateProject(finalProject).ok).toBe(true);
    const bytes = serializeProjectToFlopZip(finalProject);
    const unzipped = parseFlopZipArchive(bytes);
    expect(unzipped.formatVersion).toBe(2);
    const restoredRigs = getActivePage(unzipped).document.rigs ?? [];
    expect(restoredRigs).toHaveLength(1);
    expect(restoredRigs[0].id).toBe('rig-hero');
    expect(restoredRigs[0].bones[0].restPose.length).toBeCloseTo(150, 2);
    expect(restoredRigs[0].bindings).toHaveLength(1);
  });

  it('isolates live rig poses across sibling Component Instances without mutating Master or sibling', () => {
    const arm = makeRect('comp-arm', 100, 85, 60, 30);
    const { rig } = createRigFromDrag({ x: 80, y: 100 }, { x: 160, y: 100 }, { rigId: 'comp-rig', rootBoneId: 'c-root' });
    const boundRig = bindNodeToBone(rig, 'c-root', arm).rig;
    const comp: ComponentDefinition = {
      id: 'comp-bot',
      name: 'Bot Arm',
      scope: 'global',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
      document: {
        id: 'doc-comp-bot',
        name: 'Bot Arm',
        width: 300,
        height: 200,
        background: 'transparent',
        nodes: [arm],
        rigs: [boundRig],
      },
    };
    const instA = createComponentInstance(comp, 20, 20);
    const instB = createComponentInstance(comp, 360, 20);

    const evalA = evaluateComponentInstanceWithRigsAtTime(
      comp,
      instA.id,
      0,
      { 'comp-rig': { 'c-root': { rotationDeg: 45 } } },
    );
    const evalB = evaluateComponentInstanceWithRigsAtTime(
      comp,
      instB.id,
      0,
      {},
    );
    expect(evalA.document.nodes[0].rotation).toBeCloseTo(45, 2);
    expect(evalB.document.nodes[0].rotation).toBeCloseTo(0, 2);
    expect(comp.document.nodes[0].rotation).toBe(0);
  });

  it('supports multiple rigs on one document without collisions and preserves legacy documents without rigs', () => {
    const project = createInitialProject();
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    // Legacy no-rig project validates and round-trips through .flop cleanly
    const legacyBytes = serializeProjectToFlopZip(store.getSnapshot().editorState.project);
    const legacyRestored = parseFlopZipArchive(legacyBytes);
    expect(validateProject(legacyRestored).ok).toBe(true);
    expect(getActivePage(legacyRestored).document.rigs ?? []).toHaveLength(0);

    // Create two independent rigs bound to two separate nodes on the same page
    const nodeA = makeRect('multi-a', 100, 100);
    const nodeB = makeRect('multi-b', 340, 100);
    client.createNodes([nodeA, nodeB]);

    const rigA = createRigFromDrag({ x: 80, y: 115 }, { x: 160, y: 115 }, { rigId: 'rig-alpha', rootBoneId: 'a-root', name: 'Rig Alpha' }).rig;
    const rigB = createRigFromDrag({ x: 320, y: 115 }, { x: 400, y: 115 }, { rigId: 'rig-beta', rootBoneId: 'b-root', name: 'Rig Beta' }).rig;
    client.createRig(bindNodeToBone(rigA, 'a-root', nodeA).rig);
    client.createRig(bindNodeToBone(rigB, 'b-root', nodeB).rig);

    const doc = getActivePage(store.getSnapshot().editorState.project).document;
    expect(doc.rigs).toHaveLength(2);
    const evaluated = evaluateWorkspacePlaybackDocumentWithRigs({
      document: doc,
      activeClip: null,
      playheadMs: 0,
      isMotionSurfaceActive: false,
      isPlaying: false,
      previewActive: false,
      rigPosesByRigId: {
        'rig-alpha': { 'a-root': { rotationDeg: 35 } },
        'rig-beta': { 'b-root': { rotationDeg: -20 } },
      },
    });
    expect(evaluated.rigs?.results).toHaveLength(2);
    expect(evaluated.document.nodes.find((n) => n.id === 'multi-a')?.rotation).toBeCloseTo(35, 2);
    expect(evaluated.document.nodes.find((n) => n.id === 'multi-b')?.rotation).toBeCloseTo(-20, 2);
  });
});

describe('Phase 2B — Bone Hierarchy, Contextual Inspector & SVG Overlay UI', () => {
  it('renders BoneHierarchyPanel rows, binding badges, Rest/Live Pose status, and zero roadmap controls in BoneInspectorSection', () => {
    let { rig } = createRigFromDrag({ x: 80, y: 80 }, { x: 160, y: 80 }, { rigId: 'ui-rig', rootBoneId: 'ui-root' });
    rig = addBoneToHierarchy(rig, 'ui-root', 'child', { name: 'Piston', jointType: 'slider' }).rig;
    const sliderBone = rig.bones[1];
    rig = addBoneToHierarchy(rig, 'ui-root', 'child', { name: 'Plate', jointType: 'fixed' }).rig;
    const fixedBone = rig.bones[2];
    const rect = makeRect('part-1', 120, 65);
    rig = bindNodeToBone(rig, 'ui-root', rect).rig;

    expect(buildBoneHierarchyRows(rig)).toHaveLength(3);

    const hierarchyVNode = BoneHierarchyPanel({
      rigs: [rig],
      activeRig: rig,
      selectedBoneId: 'ui-root',
      canvasNodes: [rect],
      selectedNodeIds: [rect.id],
      activePosesByRigId: { 'ui-rig': { 'ui-root': { rotationDeg: 20 } } },
      onSelectRigAndBone: vi.fn(),
      onCreateNewRig: vi.fn(),
      onDeleteRig: vi.fn(),
      onAddChildBone: vi.fn(),
      onAddSiblingBone: vi.fn(),
      onRenameBone: vi.fn(),
      onReparentBone: vi.fn(),
      onDeleteBone: vi.fn(),
      onBindNode: vi.fn(),
      onUnbindNode: vi.fn(),
      onResetRigPose: vi.fn(),
    });
    expect(findByTestId(hierarchyVNode, 'bone-hierarchy-panel')).toBeDefined();
    expect(collectText(findByTestId(hierarchyVNode, 'rig-pose-status'))).toContain('Live Preview');
    expect(findByTestId(hierarchyVNode, 'bone-binding-row-part-1')).toBeDefined();

    // Slider bone inspector shows slider limits & slide distance slider, NOT hinge rotation slider
    const sliderInspector = BoneInspectorSection({
      rig,
      bone: sliderBone,
      canvasNodes: [rect],
      selectedNodeIds: [rect.id],
      activePose: undefined,
      rigHasLivePose: false,
      onUpdateBone: vi.fn(),
      onReparentBone: vi.fn(),
      onUpdateRootAnchor: vi.fn(),
      onUpdateLivePose: vi.fn(),
      onResetBonePose: vi.fn(),
      onResetRigPose: vi.fn(),
      onBindNode: vi.fn(),
      onRebindNode: vi.fn(),
      onUnbindNode: vi.fn(),
    });
    expect(findByTestId(sliderInspector, 'bone-limits-slider')).toBeDefined();
    expect(findByTestId(sliderInspector, 'bone-pose-slider-distance')).toBeDefined();
    expect(findByTestId(sliderInspector, 'bone-pose-rotation-slider')).toBeUndefined();
    const inspectorText = collectText(sliderInspector).toLowerCase();
    expect(inspectorText).not.toContain('elastic');
    expect(inspectorText).not.toContain('segmented');

    // Fixed bone inspector hides free rotation/translation sliders and shows locked notice
    const fixedInspector = BoneInspectorSection({
      rig,
      bone: fixedBone,
      canvasNodes: [rect],
      selectedNodeIds: [],
      activePose: undefined,
      rigHasLivePose: false,
      onUpdateBone: vi.fn(),
      onReparentBone: vi.fn(),
      onUpdateRootAnchor: vi.fn(),
      onUpdateLivePose: vi.fn(),
      onResetBonePose: vi.fn(),
      onResetRigPose: vi.fn(),
      onBindNode: vi.fn(),
      onRebindNode: vi.fn(),
      onUnbindNode: vi.fn(),
    });
    expect(findByTestId(fixedInspector, 'bone-pose-fixed-notice')).toBeDefined();
    expect(findByTestId(fixedInspector, 'bone-pose-rotation-slider')).toBeUndefined();

    // InstanceRigPreviewSection renders isolated sliders for rigged component instance
    const compDef: ComponentDefinition = {
      id: 'comp-ui',
      name: 'Rigged Comp',
      scope: 'global',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
      document: {
        id: 'doc-comp-ui',
        name: 'Rigged Comp',
        width: 300,
        height: 200,
        background: 'transparent',
        nodes: [rect],
        rigs: [rig],
      },
    };
    const instancePanel = InstanceRigPreviewSection({
      instanceNodeId: 'inst-1',
      instanceName: 'Rigged Instance 1',
      component: compDef,
      instancePoses: {},
      onUpdatePose: vi.fn(),
      onResetInstancePoses: vi.fn(),
    });
    expect(findByTestId(instancePanel, 'instance-rig-preview-inst-1')).toBeDefined();

    // BoneCanvasOverlay renders skeleton shapes, binding tether, rest ghost, and create preview
    const overlayVNode = BoneCanvasOverlay({
      rigs: [rig],
      evaluatedRigs: null,
      canvasNodes: [rect],
      toolId: 'bone-pose',
      selectedRigId: rig.id,
      selectedBoneId: 'ui-root',
      reparentSourceBoneId: null,
      activePosesByRigId: { 'ui-rig': { 'ui-root': { rotationDeg: 25 } } },
      draftCreateBone: { start: { x: 10, y: 10 }, end: { x: 90, y: 40 }, parentBoneId: 'ui-root' },
      hoveredBoneId: null,
      hoveredNodeId: null,
      invZoom: 1,
      interactive: true,
    });
    expect(findByTestId(overlayVNode, 'canvas-bone-rig-overlay')).toBeDefined();
    expect(findByTestId(overlayVNode, 'bone-shape-ui-root')).toBeDefined();
    expect(findByTestId(overlayVNode, 'bone-create-preview')).toBeDefined();
  });
});
