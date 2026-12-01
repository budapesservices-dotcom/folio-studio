import type { AnimationCanvasToolId, CanvasToolGroupId } from '../../../core/tools/operationContract';
import type { CanvasToolHandler, CanvasToolTransition } from './types';

/**
 * Native dispatch target for Contextual Animation / Rig tools.
 *
 * Architectural boundary (Native Engine First — Phase 2B / 2B.1):
 * - Design tools emit `ToolOperation` mutations through `CanvasToolHandler` ->
 *   `GeometryEngine` -> `WorkspaceCommandClient` (node geometry commands).
 * - Animation / Rig tools MUST NOT emit design-geometry `ToolOperation`s; their
 *   `CanvasToolHandler` pointer hooks intentionally return empty transitions (`{}`).
 * - Instead, `Canvas.tsx` + `BoneCanvasOverlay.tsx` intercept active animation
 *   tools and route permanent skeleton mutations exclusively through the Native
 *   Command Engine (`rig.create`, `rig.update`, `rig.delete`), while live pose
 *   preview updates transient `DocumentRigPoseInput` state without mutating
 *   saved Rest Pose or canonical design geometry.
 */
export type AnimationToolCommandTarget =
  | 'rig.create'
  | 'rig.update'
  | 'rig.delete'
  | 'transient-pose'
  | 'selection';

export interface AnimationToolDispatchSpec {
  readonly id: AnimationCanvasToolId;
  readonly interactionSurface: 'bone-canvas-overlay';
  readonly mutatesDesignGeometry: false;
  readonly commandTargets: readonly AnimationToolCommandTarget[];
  readonly usesTransientPose: boolean;
  readonly intent: string;
}

export const ANIMATION_TOOL_DISPATCH_SPECS: Readonly<
  Record<AnimationCanvasToolId, AnimationToolDispatchSpec>
> = {
  'bone-select': {
    id: 'bone-select',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['selection'],
    usesTransientPose: false,
    intent: 'Selects rigs, bones, root anchors, or Canvas objects without mutating geometry.',
  },
  'bone-create': {
    id: 'bone-create',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.create', 'rig.update'],
    usesTransientPose: false,
    intent: 'Draws a new root rig (rig.create) or child bone (rig.update) directly on Canvas.',
  },
  'bone-edit': {
    id: 'bone-edit',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Adjusts bone rest length, head position, rest rotation, or root anchor via coalesced rig.update.',
  },
  'bone-joint': {
    id: 'bone-joint',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Cycles or updates bone Joint Type (Fixed, Hinge, Slider, Free) via rig.update.',
  },
  'bone-reparent': {
    id: 'bone-reparent',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Reparents bones in two clicks while preserving world Rest Pose via rig.update.',
  },
  'bone-bind': {
    id: 'bone-bind',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Binds a clicked Canvas object to the selected bone at rest pose via rig.update.',
  },
  'bone-unbind': {
    id: 'bone-unbind',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Removes rigid bone binding from a clicked bound object or bone via rig.update.',
  },
  'bone-pose': {
    id: 'bone-pose',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['transient-pose'],
    usesTransientPose: true,
    intent: 'Drives transient live FK pose preview respecting Joint Types & limits without mutating Rest Pose.',
  },
  'bone-ik': {
    id: 'bone-ik',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['transient-pose'],
    usesTransientPose: true,
    intent: 'Solves 2D Constrained CCD Inverse Kinematics on a selected end effector into transient live pose preview without mutating Rest Pose.',
  },
  'bone-anchor': {
    id: 'bone-anchor',
    interactionSurface: 'bone-canvas-overlay',
    mutatesDesignGeometry: false,
    commandTargets: ['rig.update'],
    usesTransientPose: false,
    intent: 'Moves or toggles pinned lock on Rig Root Anchor via rig.update.',
  },
};

export function getAnimationToolDispatchSpec(
  toolId: AnimationCanvasToolId,
): AnimationToolDispatchSpec {
  return ANIMATION_TOOL_DISPATCH_SPECS[toolId];
}

function createAnimationToolHandler(spec: {
  id: AnimationCanvasToolId;
  label: string;
  description: string;
  group: CanvasToolGroupId;
  icon: string;
  shortcut: string;
  cursor: string;
}): CanvasToolHandler {
  const noOp = (): CanvasToolTransition => ({});
  return {
    id: spec.id,
    label: spec.label,
    description: spec.description,
    group: spec.group,
    icon: spec.icon,
    shortcut: spec.shortcut,
    // Intentionally emits zero design-geometry ToolOperations; see ANIMATION_TOOL_DISPATCH_SPECS.
    onPointerDown: noOp,
    onPointerMove: noOp,
    onPointerUp: noOp,
    onPointerCancel: noOp,
    onKeyDown: () => ({}),
    renderOverlay: () => null,
    cursorStyle: () => spec.cursor,
  };
}

export const boneSelectTool = createAnimationToolHandler({
  id: 'bone-select',
  label: 'Select',
  description: 'Select bones, active rigs, or bound Canvas objects without modifying design geometry.',
  group: 'rig-select',
  icon: 'cursor',
  shortcut: 'V',
  cursor: 'default',
});

export const boneCreateTool = createAnimationToolHandler({
  id: 'bone-create',
  label: 'Bone Create',
  description: 'Click and drag on Canvas to draw a new root or child bone with exact length and angle.',
  group: 'rig-create',
  icon: 'boneCreate',
  shortcut: 'B',
  cursor: 'crosshair',
});

export const boneEditTool = createAnimationToolHandler({
  id: 'bone-edit',
  label: 'Bone Edit',
  description: 'Adjust bone rest length, head position, and rest rotation directly on Canvas.',
  group: 'rig-edit',
  icon: 'boneEdit',
  shortcut: 'E',
  cursor: 'pointer',
});

export const boneJointTool = createAnimationToolHandler({
  id: 'bone-joint',
  label: 'Joint',
  description: 'Click a bone joint to inspect or cycle Joint Type (Fixed, Hinge, Slider, Free) and limits.',
  group: 'rig-joint',
  icon: 'boneJoint',
  shortcut: 'J',
  cursor: 'pointer',
});

export const boneReparentTool = createAnimationToolHandler({
  id: 'bone-reparent',
  label: 'Reparent',
  description: 'Click a bone, then click its new parent bone to reparent while preserving rest pose.',
  group: 'rig-reparent',
  icon: 'boneReparent',
  shortcut: 'R',
  cursor: 'alias',
});

export const boneBindTool = createAnimationToolHandler({
  id: 'bone-bind',
  label: 'Bind',
  description: 'Click a Canvas object to rigidly bind it to the selected bone at rest pose.',
  group: 'rig-bind',
  icon: 'boneBind',
  shortcut: 'G',
  cursor: 'cell',
});

export const boneUnbindTool = createAnimationToolHandler({
  id: 'bone-unbind',
  label: 'Unbind',
  description: 'Click a bound Canvas object or bone to release its rigid bone binding.',
  group: 'rig-unbind',
  icon: 'boneUnbind',
  shortcut: 'U',
  cursor: 'not-allowed',
});

export const bonePoseTool = createAnimationToolHandler({
  id: 'bone-pose',
  label: 'Pose',
  description: 'Drag bone handles to preview live FK motion respecting Joint Types, limits, and capabilities.',
  group: 'rig-pose',
  icon: 'bonePose',
  shortcut: 'P',
  cursor: 'grab',
});

export const boneIkTool = createAnimationToolHandler({
  id: 'bone-ik',
  label: 'IK',
  description: 'Drag the IK Target handle to pose the selected end effector chain via Constrained CCD without mutating Rest Pose.',
  group: 'rig-ik',
  icon: 'boneIk',
  shortcut: 'I',
  cursor: 'crosshair',
});

export const boneAnchorTool = createAnimationToolHandler({
  id: 'bone-anchor',
  label: 'Anchor',
  description: 'Drag the Rig Root Anchor on Canvas or click to toggle pinned root anchor lock.',
  group: 'rig-anchor',
  icon: 'boneAnchor',
  shortcut: 'A',
  cursor: 'move',
});

export const ALL_ANIMATION_TOOLS: readonly CanvasToolHandler[] = [
  boneSelectTool,
  boneCreateTool,
  boneEditTool,
  boneJointTool,
  boneReparentTool,
  boneBindTool,
  boneUnbindTool,
  bonePoseTool,
  boneIkTool,
  boneAnchorTool,
];
