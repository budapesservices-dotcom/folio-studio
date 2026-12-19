import { directSelectionTool, scaleTool, selectTool } from '../../src/engines/canvas/tools/select';
import { lassoSelectionTool } from '../../src/engines/canvas/tools/lasso-selection';
import { magicWandTool } from '../../src/engines/canvas/tools/magic-wand';
import { handTool } from '../../src/engines/canvas/tools/hand';
import { scrubbyZoomTool } from '../../src/engines/canvas/tools/scrubby-zoom';
import {
  drawArrowTool,
  drawEllipseTool,
  drawLineTool,
  drawPolygonTool,
  drawRectTool,
  drawStarTool,
  drawTextTool,
  drawTriangleTool,
  frameTool,
  sectionTool,
} from '../../src/engines/canvas/tools/draw-tools';
import {
  anchorPointTool,
  curvatureTool,
  pencilTool,
  penTool,
  scissorsTool,
  smoothTool,
} from '../../src/engines/canvas/tools/vector-tools';
import { shapeBuilderTool } from '../../src/engines/canvas/tools/shape-builder';
import { paintBucketTool, vectorBrushTool, vectorEraserTool } from '../../src/engines/canvas/tools/drawing-tools';
import { eyedropperTool, measureTool, rotateTool } from '../../src/engines/canvas/tools/utility-tools';
import { ALL_ANIMATION_TOOLS } from '../../src/engines/canvas/tools/animation-tools';
import { ToolRegistry } from '../../src/engines/canvas/tools/registry';
import type {
  CanvasToolGroupId,
  CanvasToolHandler,
  CanvasToolId,
  ToolWorkspaceScope,
  WorkspaceToolMode,
} from '../../src/engines/canvas/tools/types';

const ALL_STUDIO_TOOLS: CanvasToolHandler[] = [
  // Selection & Transform
  selectTool,
  directSelectionTool,
  scaleTool,
  lassoSelectionTool,
  magicWandTool,
  // Frame & Layout (Figma)
  frameTool,
  sectionTool,
  // Shapes (Figma + Illustrator)
  drawRectTool,
  drawEllipseTool,
  drawTriangleTool,
  drawLineTool,
  drawArrowTool,
  drawPolygonTool,
  drawStarTool,
  // Vector Craft & Vector-Native Drawing Suite
  penTool,
  curvatureTool,
  anchorPointTool,
  pencilTool,
  vectorBrushTool,
  vectorEraserTool,
  paintBucketTool,
  smoothTool,
  scissorsTool,
  shapeBuilderTool,
  // Typography
  drawTextTool,
  // Illustrator Transform
  rotateTool,
  // Inspect & Sample
  eyedropperTool,
  measureTool,
  // Viewport Navigation (shared across Design & Animation modes)
  handTool,
  scrubbyZoomTool,
  // Animation & Rig Mode Tools
  ...ALL_ANIMATION_TOOLS,
];

export const studioToolRegistry = new ToolRegistry(ALL_STUDIO_TOOLS);

export function getStudioTool(id: CanvasToolId): CanvasToolHandler {
  return studioToolRegistry.get(id);
}

