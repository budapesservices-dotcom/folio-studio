import { directSelectionTool, scaleTool, selectTool } from './select';
import { handTool } from './hand';
import { scrubbyZoomTool } from './scrubby-zoom';
import { ALL_ANIMATION_TOOLS } from './animation-tools';
import type {
  CanvasToolGroupId,
  CanvasToolHandler,
  CanvasToolId,
  ToolWorkspaceScope,
  WorkspaceToolMode,
} from './types';

export interface StudioToolGroup {
  id: CanvasToolGroupId;
  label: string;
  description: string;
  icon: string;
  tools: CanvasToolId[];
  workspaces: readonly ToolWorkspaceScope[];
}

const loadedStudioTools = new Map<CanvasToolId, CanvasToolHandler>();

function registerStudioTools(tools: readonly CanvasToolHandler[]): void {
  for (const tool of tools) {
    const existing = loadedStudioTools.get(tool.id);
    if (existing && existing !== tool) {
      throw new Error('Duplicate Canvas tool registration: ' + tool.id);
    }
    loadedStudioTools.set(tool.id, tool);
  }
}

registerStudioTools([
  selectTool,
  directSelectionTool,
  scaleTool,
  handTool,
  scrubbyZoomTool,
  ...ALL_ANIMATION_TOOLS,
]);

interface StudioToolModuleDefinition {
  key: string;
  toolIds: readonly CanvasToolId[];
  load: () => Promise<readonly CanvasToolHandler[]>;
}

const TOOL_MODULES: readonly StudioToolModuleDefinition[] = [
  {
    key: 'lasso-selection',
    toolIds: ['lasso-selection'],
    load: async () => {
      const module = await import('./lasso-selection');
      return [module.lassoSelectionTool];
    },
  },
  {
    key: 'magic-wand',
    toolIds: ['magic-wand'],
    load: async () => {
      const module = await import('./magic-wand');
      return [module.magicWandTool];
    },
  },
  {
    key: 'draw-tools',
    toolIds: [
      'frame', 'section', 'draw-rect', 'draw-ellipse', 'draw-triangle',
      'draw-line', 'draw-arrow', 'draw-polygon', 'draw-star', 'draw-text',
    ],
    load: async () => {
      const module = await import('./draw-tools');
      return [
        module.frameTool, module.sectionTool, module.drawRectTool,
        module.drawEllipseTool, module.drawTriangleTool, module.drawLineTool,
        module.drawArrowTool, module.drawPolygonTool, module.drawStarTool,
        module.drawTextTool,
      ];
    },
  },
  {
    key: 'vector-tools',
    toolIds: ['anchor-point', 'curvature', 'pencil', 'pen', 'scissors', 'smooth'],
    load: async () => {
      const module = await import('./vector-tools');
      return [
        module.anchorPointTool, module.curvatureTool, module.pencilTool,
        module.penTool, module.scissorsTool, module.smoothTool,
      ];
    },
  },
  {
    key: 'shape-builder',
    toolIds: ['shape-builder'],
    load: async () => {
      const module = await import('./shape-builder');
      return [module.shapeBuilderTool];
    },
  },
  {
    key: 'drawing-tools',
    toolIds: ['brush', 'eraser', 'paint-bucket'],
    load: async () => {
      const module = await import('./drawing-tools');
      return [module.vectorBrushTool, module.vectorEraserTool, module.paintBucketTool];
    },
  },
  {
    key: 'utility-tools',
    toolIds: ['eyedropper', 'measure', 'rotate'],
    load: async () => {
      const module = await import('./utility-tools');
      return [module.eyedropperTool, module.measureTool, module.rotateTool];
    },
  },
];

const moduleByToolId = new Map<CanvasToolId, StudioToolModuleDefinition>();
for (const definition of TOOL_MODULES) {
  for (const toolId of definition.toolIds) moduleByToolId.set(toolId, definition);
}

const pendingModuleLoads = new Map<string, Promise<void>>();

export function getLoadedStudioTool(id: CanvasToolId): CanvasToolHandler | null {
  return loadedStudioTools.get(id) ?? null;
}

export function isStudioToolLoaded(id: CanvasToolId): boolean {
  return loadedStudioTools.has(id);
}

export function getStudioTool(id: CanvasToolId): CanvasToolHandler {
  const tool = getLoadedStudioTool(id);
  if (!tool) {
    throw new Error('Canvas tool is not loaded: ' + id + '. Call loadStudioTool() before using it.');
  }
  return tool;
}

export async function loadStudioTool(id: CanvasToolId): Promise<CanvasToolHandler> {
  const alreadyLoaded = getLoadedStudioTool(id);
  if (alreadyLoaded) return alreadyLoaded;

  const definition = moduleByToolId.get(id);
  if (!definition) throw new Error('Canvas tool has no registered lazy module: ' + id);

  let pending = pendingModuleLoads.get(definition.key);
  if (!pending) {
    let tracked: Promise<void>;
    tracked = definition.load()
      .then(registerStudioTools)
      .finally(() => {
        if (pendingModuleLoads.get(definition.key) === tracked) {
          pendingModuleLoads.delete(definition.key);
        }
      });
    pendingModuleLoads.set(definition.key, tracked);
    pending = tracked;
  }

  await pending;
  return getStudioTool(id);
}

export const studioToolRegistry = {
  get: getStudioTool,
  list: (): CanvasToolHandler[] => [...loadedStudioTools.values()],
};

/**
 * Main Canvas — Complete Figma Layout & Design Studio toolset + Folio Vector Drawing & Shape Builder.
 */
export const MAIN_CANVAS_TOOL_GROUPS: readonly StudioToolGroup[] = [
  {
    id: 'selection',
    label: 'Selection',
    description: 'Select, target nested objects, scale proportionally, or select by region/fill.',
    icon: 'cursor',
    tools: ['select', 'direct-selection', 'scale', 'lasso-selection', 'magic-wand'],
    workspaces: ['main'],
  },
  {
    id: 'layout',
    label: 'Frame',
    description: 'Create Figma-style Frames and canvas Sections to structure layouts.',
    icon: 'frame',
    tools: ['frame', 'section'],
    workspaces: ['main'],
  },
  {
    id: 'shapes',
    label: 'Shape',
    description: 'Draw Rectangles, Ellipses, Triangles, Lines, Arrows, Polygons, and Stars directly on Canvas.',
    icon: 'rect',
    tools: ['draw-rect', 'draw-ellipse', 'draw-triangle', 'draw-line', 'draw-arrow', 'draw-polygon', 'draw-star'],
    workspaces: ['main'],
  },
  {
    id: 'vector',
    label: 'Vector',
    description: 'Draw Bezier paths (Pen), Vector Brush (B), Vector Eraser (E), Paint Bucket (J), Pencil (N), or Shape Builder (Shift+M).',
    icon: 'pen',
    tools: ['pen', 'pencil', 'brush', 'eraser', 'paint-bucket', 'shape-builder'],
    workspaces: ['main'],
  },
  {
    id: 'type',
    label: 'Text',
    description: 'Click or drag anywhere on the Canvas to place crisp typography.',
    icon: 'text',
    tools: ['draw-text'],
    workspaces: ['main'],
  },
  {
    id: 'inspect',
    label: 'Inspect',
    description: 'Sample colors with Eyedropper Loupe or inspect distances & angles with Precision Measure.',
    icon: 'eyedropper',
    tools: ['eyedropper', 'measure'],
    workspaces: ['main'],
  },
  {
    id: 'navigation',
    label: 'Navigation',
    description: 'Pan and scrub-zoom the Canvas viewport without editing artwork.',
    icon: 'hand',
    tools: ['hand', 'scrubby-zoom'],
    workspaces: ['main'],
  },
];

/**
 * Component Canvas — Dedicated Adobe Illustrator Vector Craft & Vector-Native Drawing Studio toolset.
 * Brings Pen, Vector Brush, Vector Eraser, Paint Bucket, Curvature, Anchor Point, Pencil,
 * Smooth, Scissors, Shape Builder, Rotate (with custom pivot), and Vector Shapes right to the forefront.
 */
export const COMPONENT_CANVAS_TOOL_GROUPS: readonly StudioToolGroup[] = [
  {
    id: 'selection',
    label: 'Selection',
    description: 'Selection (V), Direct Selection & Anchor Editor (A), Lasso (Q), Magic Wand (Y).',
    icon: 'cursor',
    tools: ['select', 'direct-selection', 'lasso-selection', 'magic-wand'],
    workspaces: ['component'],
  },
  {
    id: 'vector',
    label: 'Vector',
    description: 'Vector Craft & Drawing Suite: Pen (P), Vector Brush (B), Vector Eraser (E), Paint Bucket (J), Curvature (U), Anchor Point, Pencil (N), Smooth, Scissors (C), Shape Builder.',
    icon: 'pen',
    tools: ['pen', 'brush', 'eraser', 'paint-bucket', 'curvature', 'anchor-point', 'pencil', 'smooth', 'scissors', 'shape-builder'],
    workspaces: ['component'],
  },
  {
    id: 'shapes',
    label: 'Shape',
    description: 'Vector primitives: Rectangle (R), Ellipse (O), Triangle (Shift+T), Polygon (G), Star (Shift+G), Line (L), Arrow, Frame (F).',
    icon: 'polygon',
    tools: ['draw-rect', 'draw-ellipse', 'draw-triangle', 'draw-polygon', 'draw-star', 'draw-line', 'draw-arrow', 'frame'],
    workspaces: ['component'],
  },
  {
    id: 'transform',
    label: 'Transform',
    description: 'Illustrator Rotate with Custom Pivot (Shift+R) and Proportional Scale (K).',
    icon: 'rotate',
    tools: ['rotate', 'scale'],
    workspaces: ['component'],
  },
  {
    id: 'type',
    label: 'Text',
    description: 'Place crisp typography inside reusable component masters.',
    icon: 'text',
    tools: ['draw-text'],
    workspaces: ['component'],
  },
  {
    id: 'inspect',
    label: 'Inspect',
    description: 'Eyedropper Loupe (I) color & alpha sampling and Precision Measure (M) redlines.',
    icon: 'eyedropper',
    tools: ['eyedropper', 'measure'],
    workspaces: ['component'],
  },
  {
    id: 'navigation',
    label: 'Navigation',
    description: 'Pan (H) and Scrubby Zoom (Z) inside Component Canvas.',
    icon: 'hand',
    tools: ['hand', 'scrubby-zoom'],
    workspaces: ['component'],
  },
];

/**
 * Animation Mode — Dedicated Rigging, Bone Authoring, Binding & Live Pose Tool Rack.
 * Automatically replaces the Design Tool Rack when entering Animation Mode so Design tools
 * never clutter Animation workflows and Animation tools never accidentally mutate design artwork.
 */
export const ANIMATION_TOOL_GROUPS: readonly StudioToolGroup[] = [
  {
    id: 'rig-select',
    label: 'Select',
    description: 'Select bones, rigs, or bound objects on Canvas (V).',
    icon: 'cursor',
    tools: ['bone-select'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-create',
    label: 'Bone',
    description: 'Drag on Canvas to create a root or child bone (B).',
    icon: 'boneCreate',
    tools: ['bone-create'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-edit',
    label: 'Edit',
    description: 'Adjust bone length, head position, and rest rotation (E).',
    icon: 'boneEdit',
    tools: ['bone-edit'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-joint',
    label: 'Joint',
    description: 'Inspect or cycle Joint Type (Fixed, Hinge, Slider, Free) and limits (J).',
    icon: 'boneJoint',
    tools: ['bone-joint'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-reparent',
    label: 'Reparent',
    description: 'Change parent-child bone hierarchy while preserving rest pose (R).',
    icon: 'boneReparent',
    tools: ['bone-reparent'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-bind',
    label: 'Bind',
    description: 'Rigidly bind a Canvas object to the selected bone at rest pose (G).',
    icon: 'boneBind',
    tools: ['bone-bind'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-unbind',
    label: 'Unbind',
    description: 'Detach a bound Canvas object from its bone (U).',
    icon: 'boneUnbind',
    tools: ['bone-unbind'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-pose',
    label: 'Pose',
    description: 'Manipulate bone handles for real-time FK pose preview (P).',
    icon: 'bonePose',
    tools: ['bone-pose'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-ik',
    label: 'IK',
    description: 'Drag an IK Target handle on a selected end effector to solve the bone chain (I).',
    icon: 'boneIk',
    tools: ['bone-ik'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'rig-anchor',
    label: 'Anchor',
    description: 'Position or pin/unpin the Rig Root Anchor on Canvas (A).',
    icon: 'boneAnchor',
    tools: ['bone-anchor'],
    workspaces: ['main', 'component'],
  },
  {
    id: 'navigation',
    label: 'Pan / Zoom',
    description: 'Pan (H) and Scrubby Zoom (Z) the Canvas without modifying rigs or poses.',
    icon: 'hand',
    tools: ['hand', 'scrubby-zoom'],
    workspaces: ['main', 'component'],
  },
];

export function getStudioToolGroupsForWorkspace(
  workspace: ToolWorkspaceScope,
  mode: WorkspaceToolMode = 'design',
): readonly StudioToolGroup[] {
  if (mode === 'animation') {
    return ANIMATION_TOOL_GROUPS;
  }
  return workspace === 'component' ? COMPONENT_CANVAS_TOOL_GROUPS : MAIN_CANVAS_TOOL_GROUPS;
}

export function isToolAvailableInWorkspace(
  toolId: CanvasToolId,
  workspace: ToolWorkspaceScope,
  mode: WorkspaceToolMode = 'design',
): boolean {
  return getStudioToolGroupsForWorkspace(workspace, mode).some((group) => group.tools.includes(toolId));
}

export function findStudioToolByShortcut(
  key: string,
  shiftKey: boolean,
  workspace: ToolWorkspaceScope,
  mode: WorkspaceToolMode = 'design',
): CanvasToolId | null {
  const normalized = key.toLowerCase();
  const availableIds = new Set(
    getStudioToolGroupsForWorkspace(workspace, mode).flatMap((group) => group.tools),
  );

  if (mode === 'animation') {
    if (shiftKey) return null;
    const animationShortcutMap: Record<string, CanvasToolId> = {
      v: 'bone-select',
      b: 'bone-create',
      e: 'bone-edit',
      j: 'bone-joint',
      r: 'bone-reparent',
      g: 'bone-bind',
      u: 'bone-unbind',
      p: 'bone-pose',
      i: 'bone-ik',
      a: 'bone-anchor',
      h: 'hand',
      z: 'scrubby-zoom',
    };
    const matched = animationShortcutMap[normalized];
    return matched && availableIds.has(matched) ? matched : null;
  }

  const shiftMap: Record<string, CanvasToolId> = {
    s: 'section',
    t: 'draw-triangle',
    l: 'draw-arrow',
    g: 'draw-star',
    c: 'anchor-point',
    n: 'smooth',
    r: 'rotate',
    m: 'shape-builder',
  };
  if (shiftKey && shiftMap[normalized] && availableIds.has(shiftMap[normalized])) {
    return shiftMap[normalized];
  }

  const singleMap: Record<string, CanvasToolId> = {
    v: 'select',
    a: 'direct-selection',
    k: 'scale',
    q: 'lasso-selection',
    y: 'magic-wand',
    f: 'frame',
    r: 'draw-rect',
    o: 'draw-ellipse',
    l: 'draw-line',
    g: 'draw-polygon',
    p: 'pen',
    b: 'brush',
    e: 'eraser',
    j: 'paint-bucket',
    u: 'curvature',
    n: 'pencil',
    c: 'scissors',
    t: 'draw-text',
    i: 'eyedropper',
    m: 'measure',
    h: 'hand',
    z: 'scrubby-zoom',
  };
  if (!shiftKey && singleMap[normalized] && availableIds.has(singleMap[normalized])) {
    return singleMap[normalized];
  }
  return null;
}
