import type { AnimationCanvasToolId, CanvasToolGroupId } from '../../../core/tools/operationContract';
import type { CanvasToolHandler, CanvasToolTransition } from './types';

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
    // Animation/Rig tools operate strictly through the Bone Canvas Overlay & Native Rig commands
    // so they never accidentally move, resize, or mutate design artwork on Canvas.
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
  boneAnchorTool,
];
