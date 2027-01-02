import {
  expandSelectedLayerIds,
  getCanvasClickSelectionIds,
  type EffectiveLayerState,
} from '../../../core/document/layers';
import { classifyNodeChange } from '../../../core/document/nodeChanges';
import type { AnchorRef, CssLengthValue, DesignNode, FrameNode, PathNode, RectNode } from '../../../core/document/types';
import {
  applyMatrixToPoint,
  applyMatrixToVector,
  computeAncestorChainMatrix,
  computeNodeWorldMatrix,
  isIdentityMatrix,
  invertMatrixConditionAware,
  resolveNodePivot,
  resolveOriginPointInBox,
  worldDeltaToParentLocal,
  transformBoxToWorldCorners,
  type Matrix2D,
} from '../../../core/transform';
import {
  deleteAnchorByRef,
  deleteAnchorPoint,
  findAnchorByRef,
  getPathContours,
  MAIN_CONTOUR_ID,
  mapPathContour,
  normalizePathNode,
  setAllPathCornerRadii,
  setAnchorCornerRadius,
  toggleAnchorPointType,
  toggleAnchorPointTypeByRef,
  updateParametricPathNode,
} from '../../../core/document/vector';
import { doesMarqueeIntersectClippedNode } from '../clipIntersection';
import { selectAnchorsInWorldRect } from '../lasso';
import { serializeOpCoalesceKey } from '../../history/opSignature';
import {
  buildAutoLayoutReorderPreviewNodes,
  buildAutoLayoutScrubPreviewNodes,
  computeScrubbedGap,
  computeScrubbedPadding,
  isAutoLayoutContainer,
  resolveAutoLayoutKeyboardReorder,
  resolveAutoLayoutReorder,
} from '../autoLayoutHandles';
import {
  getBounds,
  getVisualSelectionBounds,
  getVisualSelectionLocalBounds,
  type ResizeHandle,
  getWorldBounds,
  nodesGeometryChanged,
  resizeNodes,
  rotateNodesAroundPivot,
  snapPointToTargets,
  solveResizeSnap,
  solveAffineResizeSnap,
  solveTranslationSnap,
} from '../geometry';
import {
  applyWorldDeltaToVisualOffset,
  isFlowChildInsideAutoLayout,
  resolveFlowChildVisualDragRoots,
} from './freeformVisualDrag';
import type {
  CanvasToolContext,
  CanvasToolHandler,
  CanvasToolId,
  CanvasToolPointerInput,
  CanvasToolTransition,
  GestureModifierSnapshot,
  SelectTransformSession,
} from './types';
import { getCanvasUnitsPerPixel, rectangleBounds } from './geometry';
import { computeAutoLayoutNodes } from '../../layout/autoLayout';

function captureModifiers(event: CanvasToolPointerInput): GestureModifierSnapshot {
  return {
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
  };
}

function withSessionModifiers(
  event: CanvasToolPointerInput,
  saved?: GestureModifierSnapshot,
): CanvasToolPointerInput {
  if (!saved) return event;
  return {
    ...event,
    shiftKey: saved.shiftKey,
    altKey: saved.altKey,
    ctrlKey: saved.ctrlKey,
    metaKey: saved.metaKey,
  };
}

function isSameAnchorRef(a: AnchorRef, b: AnchorRef): boolean {
  return a.nodeId === b.nodeId && a.contourId === b.contourId && a.pointId === b.pointId;
}

function getAnchorScreenDistance(
  start: { x: number; y: number },
  startClientX: number | undefined,
  startClientY: number | undefined,
  event: CanvasToolPointerInput,
  fallbackZoom: number,
): number {
  if (typeof startClientX === 'number' && typeof startClientY === 'number') {
    return Math.hypot(event.clientX - startClientX, event.clientY - startClientY);
  }
  return Math.hypot(event.point.x - start.x, event.point.y - start.y) * Math.max(0.01, fallbackZoom);
}

function resolveAnchorSelectionNodes(
  anchors: readonly AnchorRef[],
  fallbackNodeId: string,
  canvasNodes?: readonly DesignNode[],
): string[] {
  if (anchors.length === 0) return [fallbackNodeId];
  const idSet = new Set<string>();
  for (const anchor of anchors) {
    idSet.add(anchor.nodeId);
  }
  if (canvasNodes && canvasNodes.length > 0) {
    const ordered = canvasNodes.filter((n) => idSet.has(n.id)).map((n) => n.id);
    if (ordered.length > 0) return ordered;
  }
  return Array.from(idSet);
}

function computeAngleDeg(center: { x: number; y: number }, point: { x: number; y: number }): number {
  return (Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI;
}

/**
 * Maps a local resize side to the corresponding world-AABB side when the
 * affine basis is axis-aligned or quarter-turned. For arbitrary rotation/shear
 * an AABB side is not the same geometric edge, so snapping must not pretend it is.
 */
function resolveAffineResizeSnapHandle(
  handle: ResizeHandle,
  worldMatrix: Matrix2D,
): ResizeHandle | null {
  const [a, b, c, d] = worldMatrix;
  const epsilon = 1e-5;
  const axisAligned = Math.abs(b) <= epsilon && Math.abs(c) <= epsilon;
  const axisSwapped = Math.abs(a) <= epsilon && Math.abs(d) <= epsilon;
  if (!axisAligned && !axisSwapped) return null;

  const mapDirection = (x: number, y: number): 'n' | 'e' | 's' | 'w' =>
    Math.abs(x) >= Math.abs(y)
      ? (x >= 0 ? 'e' : 'w')
      : (y >= 0 ? 's' : 'n');

  const horizontalAxis = handle.includes('e')
    ? mapDirection(a, b)
    : handle.includes('w')
      ? mapDirection(-a, -b)
      : null;
  const verticalAxis = handle.includes('s')
    ? mapDirection(c, d)
    : handle.includes('n')
      ? mapDirection(-c, -d)
      : null;
  const mappedHorizontal = [horizontalAxis, verticalAxis].find((side) => side === 'e' || side === 'w');
  const mappedVertical = [horizontalAxis, verticalAxis].find((side) => side === 'n' || side === 's');
  if (mappedHorizontal && mappedVertical) return `${mappedVertical}${mappedHorizontal}` as ResizeHandle;
  return (mappedHorizontal ?? mappedVertical) as ResizeHandle | null;
}

function createCloneId(): string {
  const rand = globalThis.crypto?.randomUUID?.();
  return `node-${rand ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

function getOrCreateCloneIdMap(
  nodes: readonly DesignNode[],
  existing?: Record<string, string>,
): Record<string, string> {
  if (existing) return existing;
  const map: Record<string, string> = {};
  for (const node of nodes) {
    map[node.id] = createCloneId();
  }
  return map;
}

function cloneNodesForDuplicate(
  nodes: readonly DesignNode[],
  dx: number,
  dy: number,
  idMap: Record<string, string>,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  return nodes.map((node) => {
    const clonedId = idMap[node.id] ?? createCloneId();
    const remappedParent = node.parentId && idMap[node.parentId] ? idMap[node.parentId] : node.parentId;
    const remappedClip = node.clipMaskBaseId && idMap[node.clipMaskBaseId] ? idMap[node.clipMaskBaseId] : node.clipMaskBaseId;
    // Alt+Drag delta is measured in world space. Each cloned node stores x/y in
    // its own parent coordinate space, so convert through the full ancestor chain
    // just like ordinary child dragging before writing the duplicated geometry.
    const localDelta = node.parentId
      ? worldDeltaToParentLocal(computeAncestorChainMatrix(node, nodeById), { x: dx, y: dy }) ?? { x: dx, y: dy }
      : { x: dx, y: dy };
    return {
      ...node,
      id: clonedId,
      name: `${node.name} Copy`,
      x: Math.round((node.x + localDelta.x) * 100) / 100,
      y: Math.round((node.y + localDelta.y) * 100) / 100,
      ...(remappedParent !== undefined ? { parentId: remappedParent } : {}),
      ...(remappedClip !== undefined ? { clipMaskBaseId: remappedClip } : {}),
    };
  });
}

function computeCornerRadiusFromLocal(
  node: RectNode | FrameNode,
  corner: 'nw' | 'ne' | 'se' | 'sw',
  localPt: { x: number; y: number },
  resetZero: boolean,
): number {
  if (resetZero) return 0;
  const maxR = Math.floor(Math.min(node.width, node.height) / 2);
  const cornerX = corner.includes('e') ? node.width : 0;
  const cornerY = corner.includes('s') ? node.height : 0;
  const insetX = corner.includes('e') ? cornerX - localPt.x : localPt.x - cornerX;
  const insetY = corner.includes('s') ? cornerY - localPt.y : localPt.y - cornerY;
  const raw = Math.max(insetX, insetY);
  return Math.max(0, Math.min(maxR, Math.round(raw)));
}

function computeStarInnerRatioFromLocal(
  node: PathNode,
  localPt: { x: number; y: number },
): number {
  const rx = Math.max(4, node.width / 2);
  const ry = Math.max(4, node.height / 2);
  const nx = (localPt.x - rx) / rx;
  const ny = (localPt.y - ry) / ry;
  const ratio = Math.hypot(nx, ny);
  return Math.max(0.15, Math.min(0.9, Math.round(ratio * 100) / 100));
}

/**
 * Keeps anchor references whose PathNode remains in the current object selection
 * and whose point still exists. This is used when the selection changes so an
 * Lasso -> Direct Selection handoff does not discard valid anchors.
 */
export function reconcileSelectedAnchorsForSelection(
  selectedAnchors: readonly AnchorRef[] | undefined,
  selectedPathNodes: readonly PathNode[],
): readonly AnchorRef[] {
  if (!selectedAnchors || selectedAnchors.length === 0) return selectedAnchors ?? [];
  if (selectedPathNodes.length === 0) return [];

  const pathById = new Map<string, PathNode>();
  for (const node of selectedPathNodes) {
    pathById.set(node.id, node);
  }
  const seen = new Set<string>();
  const result: AnchorRef[] = [];
  for (const ref of selectedAnchors) {
    const node = pathById.get(ref.nodeId);
    if (!node || !findAnchorByRef(node, ref)) continue;
    const key = `${ref.nodeId}\\0${ref.contourId}\\0${ref.pointId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }

  // Preserve referential identity when all refs are still valid and already unique.
  if (
    result.length === selectedAnchors.length &&
    result.every((ref, index) => ref === selectedAnchors[index])
  ) {
    return selectedAnchors;
  }
  return result;
}

export function deriveActiveAnchorFromSelection(
  selectedAnchors: readonly AnchorRef[] | undefined,
  nodes: readonly DesignNode[],
): { nodeId: string; pointIndex: number; contourId: string; pointId: string } | null {
  if (!selectedAnchors || selectedAnchors.length === 0) return null;
  const last = selectedAnchors[selectedAnchors.length - 1];
  const node = nodes.find((n): n is PathNode => n.id === last.nodeId && n.type === 'path');
  if (!node) return null;
  const found = findAnchorByRef(node, last);
  if (!found) return null;
  return {
    nodeId: last.nodeId,
    contourId: last.contourId,
    pointId: last.pointId,
    pointIndex: found.pointIndex,
  };
}

/**
 * Resolves a world-space pointer through the complete node + ancestor affine
 * transform. Path geometry is stored relative to the node's x/y origin, while
 * computeNodeWorldMatrix maps positioned document-space geometry into the world.
 * Guards against singular / near-zero determinant matrices (`|det| < 1e-10`).
 */
export function getNodeWorldToGeometryLocalMatrix(
  node: DesignNode,
  context: CanvasToolContext,
) {
  const nodeById =
    context.staticNodeById ?? new Map(context.canvasNodes.map((candidate) => [candidate.id, candidate]));
  const world = computeNodeWorldMatrix(node, nodeById);
  return invertMatrixConditionAware(world);
}

function worldPointToNodeGeometryLocal(
  inverseWorldMatrix: Matrix2D,
  node: DesignNode,
  worldPoint: { x: number; y: number },
): { x: number; y: number } {
  const documentPoint = applyMatrixToPoint(inverseWorldMatrix, worldPoint);
  return {
    x: documentPoint.x - node.x,
    y: documentPoint.y - node.y,
  };
}


function roundResizeMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

function scalePxLength(value: CssLengthValue | undefined, factor: number): CssLengthValue | undefined {
  if (!value || value.unit !== 'px') return value;
  return { ...value, value: roundResizeMetric(value.value * factor) };
}

function scalePxTrackTemplate(value: string | undefined, factor: number): string | undefined {
  if (!value) return value;
  return value.replace(/(-?\d+(?:\.\d+)?)px\b/g, (_match, raw: string) =>
    String(roundResizeMetric(Number(raw) * factor)) + 'px',
  );
}

function scaleNodeResizeMetrics(node: DesignNode, scaleX: number, scaleY: number): DesignNode {
  const layout = node.layout;
  const rowDirection = layout?.direction === 'row' || layout?.direction === 'row-reverse';
  const gapScale = layout?.mode === 'flex'
    ? rowDirection ? scaleX : scaleY
    : Math.sqrt(Math.max(0.000001, scaleX * scaleY));
  const nextLayout = layout
    ? {
        ...layout,
        gap: roundResizeMetric(layout.gap * gapScale),
        padding: {
          top: roundResizeMetric(layout.padding.top * scaleY),
          right: roundResizeMetric(layout.padding.right * scaleX),
          bottom: roundResizeMetric(layout.padding.bottom * scaleY),
          left: roundResizeMetric(layout.padding.left * scaleX),
        },
        ...(Math.abs(scaleX - scaleY) > 0.0001 ? { paddingMode: 'per-side' as const } : {}),
        ...(layout.mode !== 'none'
          ? {
              columnGap: roundResizeMetric((layout.columnGap ?? layout.gap) * scaleX),
              rowGap: roundResizeMetric((layout.rowGap ?? layout.gap) * scaleY),
            }
          : {
              ...(layout.columnGap !== undefined ? { columnGap: roundResizeMetric(layout.columnGap * scaleX) } : {}),
              ...(layout.rowGap !== undefined ? { rowGap: roundResizeMetric(layout.rowGap * scaleY) } : {}),
            }),
        ...(layout.gridMinColumnWidth ? { gridMinColumnWidth: scalePxLength(layout.gridMinColumnWidth, scaleX) } : {}),
        ...(layout.gridTemplateColumns ? { gridTemplateColumns: scalePxTrackTemplate(layout.gridTemplateColumns, scaleX) } : {}),
        ...(layout.gridTemplateRows ? { gridTemplateRows: scalePxTrackTemplate(layout.gridTemplateRows, scaleY) } : {}),
      }
    : undefined;
  const child = node.layoutChild;
  const nextChild = child
    ? {
        ...child,
        ...(child.widthValue ? { widthValue: scalePxLength(child.widthValue, scaleX) } : {}),
        ...(child.heightValue ? { heightValue: scalePxLength(child.heightValue, scaleY) } : {}),
        ...(child.minWidthValue ? { minWidthValue: scalePxLength(child.minWidthValue, scaleX) } : {}),
        ...(child.maxWidthValue ? { maxWidthValue: scalePxLength(child.maxWidthValue, scaleX) } : {}),
        ...(child.minHeightValue ? { minHeightValue: scalePxLength(child.minHeightValue, scaleY) } : {}),
        ...(child.maxHeightValue ? { maxHeightValue: scalePxLength(child.maxHeightValue, scaleY) } : {}),
        ...(child.minWidth !== undefined ? { minWidth: roundResizeMetric(child.minWidth * scaleX) } : {}),
        ...(child.maxWidth !== undefined ? { maxWidth: roundResizeMetric(child.maxWidth * scaleX) } : {}),
        ...(child.minHeight !== undefined ? { minHeight: roundResizeMetric(child.minHeight * scaleY) } : {}),
        ...(child.maxHeight !== undefined ? { maxHeight: roundResizeMetric(child.maxHeight * scaleY) } : {}),
        ...(child.inset
          ? {
              inset: {
                ...child.inset,
                ...(child.inset.left ? { left: scalePxLength(child.inset.left, scaleX) } : {}),
                ...(child.inset.right ? { right: scalePxLength(child.inset.right, scaleX) } : {}),
                ...(child.inset.top ? { top: scalePxLength(child.inset.top, scaleY) } : {}),
                ...(child.inset.bottom ? { bottom: scalePxLength(child.inset.bottom, scaleY) } : {}),
              },
            }
          : {}),
      }
    : undefined;
  return {
    ...node,
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(nextChild ? { layoutChild: nextChild } : {}),
  };
}

function isResizeHierarchyContainer(node: DesignNode): boolean {
  return node.type === 'frame' || node.type === 'group'
    || ('isContainer' in node && node.isContainer === true);
}

function getResizeAnchorPoint(
  bounds: { x: number; y: number; width: number; height: number },
  handle: ResizeHandle,
  fromCenter: boolean,
  pivot?: { x: number; y: number } | null,
  origin?: string,
): { x: number; y: number } {
  if (pivot) return pivot;
  if (origin) return resolveOriginPointInBox(bounds, origin as Parameters<typeof resolveOriginPointInBox>[1]);
  if (fromCenter) return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  if (handle === 'e') return { x: bounds.x, y: bounds.y + bounds.height / 2 };
  if (handle === 'w') return { x: bounds.x + bounds.width, y: bounds.y + bounds.height / 2 };
  if (handle === 'n') return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height };
  if (handle === 's') return { x: bounds.x + bounds.width / 2, y: bounds.y };
  if (handle === 'ne') return { x: bounds.x, y: bounds.y + bounds.height };
  if (handle === 'nw') return { x: bounds.x + bounds.width, y: bounds.y + bounds.height };
  if (handle === 'sw') return { x: bounds.x + bounds.width, y: bounds.y };
  return { x: bounds.x, y: bounds.y };
}

/**
 * Resizing changes the node's own transform pivot when width/height changes.
 * Compensate the root's parent-local translation so the fixed resize anchor
 * remains at exactly the same world point, even under rotated/sheared ancestors.
 */
function preserveAffineResizeAnchor(
  original: DesignNode,
  resized: DesignNode,
  handle: ResizeHandle,
  nodeById: ReadonlyMap<string, DesignNode>,
  options: {
    fromCenter: boolean;
    pivot?: { x: number; y: number } | null;
    origin?: string;
  },
): DesignNode {
  const originalBounds = getVisualSelectionLocalBounds(original);
  const resizedBounds = getVisualSelectionLocalBounds(resized);
  const beforeAnchor = getResizeAnchorPoint(
    originalBounds,
    handle,
    options.fromCenter,
    options.pivot,
    options.origin,
  );
  const afterAnchor = getResizeAnchorPoint(
    resizedBounds,
    handle,
    options.fromCenter,
    options.pivot,
    options.origin,
  );
  const beforeWorld = applyMatrixToPoint(computeNodeWorldMatrix(original, nodeById), beforeAnchor);
  const resizedMap = new Map(nodeById);
  resizedMap.set(resized.id, resized);
  const afterWorld = applyMatrixToPoint(computeNodeWorldMatrix(resized, resizedMap), afterAnchor);
  const correction = worldDeltaToParentLocal(
    computeAncestorChainMatrix(original, nodeById),
    { x: beforeWorld.x - afterWorld.x, y: beforeWorld.y - afterWorld.y },
  );
  if (!correction) return resized;
  return {
    ...resized,
    // Keep sub-cent precision here: ancestor scale can amplify a 0.01 local
    // rounding step into a visible world-space anchor jump.
    x: Math.round((resized.x + correction.x) * 10000) / 10000,
    y: Math.round((resized.y + correction.y) * 10000) / 10000,
  };
}

function isFlowChildInAutoLayout(
  node: DesignNode,
  parent: DesignNode | undefined,
): boolean {
  if (!parent?.layout) return false;
  if (parent.layout.mode !== 'flex' && parent.layout.mode !== 'grid') return false;
  const pos = node.layoutChild?.position;
  return pos !== 'absolute' && pos !== 'fixed';
}

function getCenterAlignedResizeAxes(
  node: DesignNode,
  parent: DesignNode | undefined,
): { centerX: boolean; centerY: boolean } {
  if (!isFlowChildInAutoLayout(node, parent) || parent?.layout?.mode !== 'flex') {
    return { centerX: false, centerY: false };
  }
  const dir = parent.layout.direction ?? 'row';
  const isRow = dir === 'row' || dir === 'row-reverse';
  const effectiveAlign =
    node.layoutChild?.alignSelf && node.layoutChild.alignSelf !== 'auto'
      ? node.layoutChild.alignSelf
      : (parent.layout.alignItems ?? 'start');
  const justify = parent.layout.justifyContent ?? 'start';
  const centerMain = justify === 'center';
  const centerCross = effectiveAlign === 'center';
  return {
    centerX: isRow ? centerMain : centerCross,
    centerY: isRow ? centerCross : centerMain,
  };
}

function clampResizeAxis(value: number, min?: number, max?: number): number {
  let out = Math.max(1, value);
  if (min !== undefined && Number.isFinite(min)) out = Math.max(out, min);
  if (max !== undefined && Number.isFinite(max)) out = Math.min(out, max);
  return out;
}

function buildFrameResizeReflowPreview(
  context: CanvasToolContext,
  session: SelectTransformSession,
  resizedNodes: readonly DesignNode[],
  affectsWidth: boolean,
  affectsHeight: boolean,
): DesignNode[] {
  const selectedIds = new Set(session.selectionIds ?? session.ids);
  const originalById = new Map(session.nodes.map((node) => [node.id, node]));
  const resizedById = new Map(resizedNodes.map((node) => [node.id, node]));
  const canvasById = context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
  const selectedRoots = session.nodes.filter((node) => {
    if (!selectedIds.has(node.id)) return false;
    let parentId = node.parentId;
    const visited = new Set<string>([node.id]);
    while (parentId && !visited.has(parentId)) {
      if (selectedIds.has(parentId)) return false;
      visited.add(parentId);
      parentId = originalById.get(parentId)?.parentId ?? null;
    }
    return true;
  });
  const scaleSource = selectedRoots.find(isResizeHierarchyContainer) ?? selectedRoots[0];
  const originalScaleSource = scaleSource ? originalById.get(scaleSource.id) : undefined;
  const resizedScaleSource = scaleSource ? resizedById.get(scaleSource.id) : undefined;
  const scaleX = originalScaleSource && resizedScaleSource && originalScaleSource.width > 0
    ? resizedScaleSource.width / originalScaleSource.width : 1;
  const scaleY = originalScaleSource && resizedScaleSource && originalScaleSource.height > 0
    ? resizedScaleSource.height / originalScaleSource.height : 1;

  const adjusted = resizedNodes.map((raw) => {
    const original = originalById.get(raw.id);
    if (!original) return raw;
    let node = scaleNodeResizeMetrics(raw, scaleX, scaleY);
    if (!selectedIds.has(node.id)) return node;
    const widthChanged = affectsWidth && Math.abs(raw.width - original.width) > 0.01;
    const heightChanged = affectsHeight && Math.abs(raw.height - original.height) > 0.01;
    if (!widthChanged && !heightChanged) return node;

    const parent = node.parentId ? canvasById.get(node.parentId) : undefined;
    const isFlowChild = isFlowChildInAutoLayout(node, parent);
    const isAutoLayoutContainer = node.layout?.mode === 'flex' || node.layout?.mode === 'grid';

    if (widthChanged && (node.layoutChild?.minWidth !== undefined || node.layoutChild?.maxWidth !== undefined)) {
      const clampedW = clampResizeAxis(node.width, node.layoutChild.minWidth, node.layoutChild.maxWidth);
      if (clampedW !== node.width) node = { ...node, width: clampedW };
    }
    if (heightChanged && (node.layoutChild?.minHeight !== undefined || node.layoutChild?.maxHeight !== undefined)) {
      const clampedH = clampResizeAxis(node.height, node.layoutChild.minHeight, node.layoutChild.maxHeight);
      if (clampedH !== node.height) node = { ...node, height: clampedH };
    }

    if (!node.layoutChild && !isFlowChild && !isAutoLayoutContainer) return node;
    const nextChild = { ...(node.layoutChild ?? {}) };
    let mutated = false;
    if (widthChanged) {
      if (nextChild.widthValue !== undefined) { delete nextChild.widthValue; mutated = true; }
      if (nextChild.widthMode && nextChild.widthMode !== 'fixed') {
        nextChild.widthMode = 'fixed';
        mutated = true;
      } else if (!nextChild.widthMode && isFlowChild && parent?.layout?.mode === 'grid') {
        nextChild.widthMode = 'fixed';
        mutated = true;
      }
    }
    if (heightChanged) {
      if (nextChild.heightValue !== undefined) { delete nextChild.heightValue; mutated = true; }
      if (nextChild.heightMode && nextChild.heightMode !== 'fixed') {
        nextChild.heightMode = 'fixed';
        mutated = true;
      }
    }
    if (isFlowChild && parent?.layout) {
      const isFlex = parent.layout.mode === 'flex';
      const dir = parent.layout.direction ?? 'row';
      const isRow = dir === 'row' || dir === 'row-reverse';
      const crossChanged = isFlex ? (isRow ? heightChanged : widthChanged) : heightChanged;
      if (crossChanged && nextChild.alignSelf === 'stretch') {
        // A user resizing a stretched child explicitly detaches that axis from stretch.
        delete nextChild.alignSelf;
        mutated = true;
      }
    }
    if (mutated) node = { ...node, layoutChild: nextChild };
    return node;
  });

  const reflowContainerIds: string[] = [];
  const seenContainerIds = new Set<string>();
  for (const root of selectedRoots) {
    if (isResizeHierarchyContainer(root) && !seenContainerIds.has(root.id)) {
      seenContainerIds.add(root.id);
      reflowContainerIds.push(root.id);
    }
    const isAffineResizeRoot = Boolean(session.resizeRootId === root.id && session.resizeWorldToLocal);
    if (!isAffineResizeRoot && root.parentId && !seenContainerIds.has(root.parentId)) {
      const parent = canvasById.get(root.parentId);
      if (isFlowChildInAutoLayout(root, parent) && parent) {
        seenContainerIds.add(parent.id);
        reflowContainerIds.push(parent.id);
      }
    }
  }
  if (!reflowContainerIds.length) return adjusted;
  const adjustedById = new Map(adjusted.map((node) => [node.id, node]));
  let workingNodes = context.canvasNodes.map((node) => adjustedById.get(node.id) ?? node);
  const activeBreakpoint = context.activeBreakpoint ?? 'desktop';
  for (const containerId of reflowContainerIds) {
    workingNodes = computeAutoLayoutNodes(workingNodes, {
      breakpoint: activeBreakpoint,
      tokens: context.designTokens,
      onlyContainerId: containerId,
    });
  }
  const solvedById = new Map(workingNodes.map((node) => [node.id, node]));
  // Affine Frame resize submits only the selected root's local slot geometry.
  // Return the complete transform scope so pointer-up can compare and commit the
  // reflowed descendants atomically instead of dropping the preview as a length mismatch.
  const outputScope = resizedNodes.length < session.nodes.length ? session.nodes : resizedNodes;
  return outputScope.map((node) => {
    const original = originalById.get(node.id);
    if (original && isNodeEffectivelyLocked(original, canvasById, context.layerStates)) {
      return original;
    }
    return solvedById.get(node.id) ?? node;
  });
}

export function isNodeEffectivelyLocked(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  layerStates?: ReadonlyMap<string, EffectiveLayerState> | null,
): boolean {
  if (node.locked) return true;
  if (layerStates?.get(node.id)?.locked) return true;
  let parentId = node.parentId;
  let guard = 0;
  while (parentId && guard < 64) {
    guard += 1;
    if (layerStates?.get(parentId)?.locked) return true;
    const parent = nodeById.get(parentId);
    if (!parent) break;
    if (parent.locked) return true;
    parentId = parent.parentId;
  }
  return false;
}

export interface NudgeCoalesceBatch {
  readonly key: string;
  readonly nodeIds: readonly string[];
  readonly dx: number;
  readonly dy: number;
  readonly count: number;
  readonly committedNodes: readonly DesignNode[];
}

export interface NudgeCoalescerOptions {
  readonly windowMs?: number;
  readonly now?: () => number;
  readonly onCommit: (batch: NudgeCoalesceBatch) => void;
}

export interface NudgeCoalescer {
  push(params: {
    key: string;
    dx: number;
    dy: number;
    nodes: readonly DesignNode[];
    timestamp?: number;
  }): void;
  flush(): boolean;
  hasPending(): boolean;
  reset(): void;
}

export function buildNudgeCoalesceKey(
  nodeIds: readonly string[],
  key: string,
  shiftKey: boolean,
  documentId = 'default',
): string {
  return serializeOpCoalesceKey({
    documentId,
    kind: 'node-nudge',
    nodeIds,
    axisOrModifier: `${key}:${shiftKey ? 'shift' : 'base'}`,
  });
}

export function createNudgeCoalescer(options: NudgeCoalescerOptions): NudgeCoalescer {
  const windowMs = options.windowMs ?? 400;
  const now = options.now ?? (() => Date.now());
  let pending: {
    key: string;
    nodeIds: readonly string[];
    dx: number;
    dy: number;
    count: number;
    committedNodes: readonly DesignNode[];
    lastTimestamp: number;
  } | null = null;

  const flush = (): boolean => {
    if (!pending) return false;
    const batch: NudgeCoalesceBatch = {
      key: pending.key,
      nodeIds: pending.nodeIds,
      dx: pending.dx,
      dy: pending.dy,
      count: pending.count,
      committedNodes: pending.committedNodes,
    };
    pending = null;
    options.onCommit(batch);
    return true;
  };

  return {
    push(params) {
      const ts = params.timestamp ?? now();
      if (pending && (pending.key !== params.key || ts - pending.lastTimestamp > windowMs)) {
        flush();
      }
      if (pending) {
        pending.dx += params.dx;
        pending.dy += params.dy;
        pending.count += 1;
        pending.committedNodes = params.nodes;
        pending.lastTimestamp = ts;
      } else {
        pending = {
          key: params.key,
          nodeIds: params.nodes.map((n) => n.id),
          dx: params.dx,
          dy: params.dy,
          count: 1,
          committedNodes: params.nodes,
          lastTimestamp: ts,
        };
      }
    },
    flush,
    hasPending: () => pending !== null,
    reset() {
      pending = null;
    },
  };
}

function createSelectTool(id: CanvasToolId, exactLayer: boolean, uniformScale = false): CanvasToolHandler {
  const label = uniformScale ? 'Scale' : exactLayer ? 'Direct Selection' : 'Select';
  const shortcut = uniformScale ? 'K' : exactLayer ? 'A' : 'V';
  const resolveTransformScopeNodes = (
    selectedIds: readonly string[],
    canvasNodes: readonly DesignNode[],
    selectableNodes: readonly DesignNode[],
    skipExpansion: boolean,
    layerStates?: ReadonlyMap<string, EffectiveLayerState> | null,
  ): DesignNode[] => {
    const selectedSet = new Set(selectedIds);
    const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
    if (skipExpansion) {
      return selectableNodes.filter(
        (node) => selectedSet.has(node.id) && !isNodeEffectivelyLocked(node, nodeById, layerStates),
      );
    }
    const expandedSet = new Set(expandSelectedLayerIds(canvasNodes, selectedIds));
    const selectableIdSet = new Set(selectableNodes.map((node) => node.id));
    return canvasNodes.filter(
      (node) =>
        expandedSet.has(node.id)
        && !isNodeEffectivelyLocked(node, nodeById, layerStates)
        && (selectedSet.has(node.id) ? selectableIdSet.has(node.id) : true),
    );
  };

  const resolveResizeScopeNodes = (
    selectedIds: readonly string[],
    canvasNodes: readonly DesignNode[],
    selectableNodes: readonly DesignNode[],
    skipExpansion: boolean,
    isUniformScale: boolean,
    layerStates?: ReadonlyMap<string, EffectiveLayerState> | null,
  ): DesignNode[] => {
    const selectedSet = new Set(selectedIds);
    const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
    const selectableIdSet = new Set(selectableNodes.map((node) => node.id));
    if (skipExpansion) {
      const directNodes = selectableNodes.filter(
        (node) => selectedSet.has(node.id) && !isNodeEffectivelyLocked(node, nodeById, layerStates),
      );
      const frameDescendantIds = new Set<string>();
      for (const node of directNodes) {
        if (node.type === 'frame' || ('isContainer' in node && node.isContainer === true)) {
          for (const descendantId of expandSelectedLayerIds(canvasNodes, [node.id])) frameDescendantIds.add(descendantId);
        }
      }
      return canvasNodes.filter((node) =>
        !isNodeEffectivelyLocked(node, nodeById, layerStates)
        && (selectedSet.has(node.id) ? selectableIdSet.has(node.id) : frameDescendantIds.has(node.id)),
      );
    }
    // V2.3 Composition Scale (Scale Tool `K`): scale ONLY top-most selected roots via
    // persistent `scaleX`/`scaleY` so descendants inherit hierarchically without double-scaling
    // and without mutating child slots, typography, gap/padding, or master Components.
    if (isUniformScale) {
      const hasSelectedAncestor = (node: DesignNode): boolean => {
        let pid = node.parentId;
        const seen = new Set<string>([node.id]);
        while (pid && !seen.has(pid)) {
          if (selectedSet.has(pid)) return true;
          seen.add(pid);
          pid = nodeById.get(pid)?.parentId ?? null;
        }
        return false;
      };
      return canvasNodes.filter(
        (node) =>
          selectedSet.has(node.id) &&
          selectableIdSet.has(node.id) &&
          !isNodeEffectivelyLocked(node, nodeById, layerStates) &&
          !hasSelectedAncestor(node),
      );
    }
    const scopeIds = new Set<string>();
    const frameDescendantIds = new Set<string>();
    for (const id of selectedIds) {
      const node = nodeById.get(id);
      if (!node || isNodeEffectivelyLocked(node, nodeById, layerStates)) continue;
      scopeIds.add(id);
      if (node.type === 'frame' || ('isContainer' in node && node.isContainer === true)) {
        for (const descendantId of expandSelectedLayerIds(canvasNodes, [id])) {
          scopeIds.add(descendantId);
          frameDescendantIds.add(descendantId);
        }
      } else if (node.type === 'group') {
        for (const descendantId of expandSelectedLayerIds(canvasNodes, [id])) scopeIds.add(descendantId);
      }
    }
    return canvasNodes.filter(
      (node) =>
        scopeIds.has(node.id)
        && !isNodeEffectivelyLocked(node, nodeById, layerStates)
        && (selectedSet.has(node.id)
          ? selectableIdSet.has(node.id)
          : frameDescendantIds.has(node.id) || !node.locked),
    );
  };

  return {
    id,
    label,
    shortcut,
    description: uniformScale
      ? 'Scale objects, strokes, corner radii and typography proportionally together.'
      : exactLayer
        ? 'Select a nested child directly or drag vector anchor points and Bezier handles (Delete removes anchor).'
        : 'Select, move (Shift locks axis, Alt+Drag clones), resize (Alt from center), and scrub Smart Handles.',
    group: 'selection',
    icon: uniformScale ? 'scale' : exactLayer ? 'directSelection' : 'cursor',
    onPointerDown(event, context): CanvasToolTransition {
      if (event.button !== 0) return {};

      // On-Canvas Smart Handles (Corner Radius, Star Inner Ratio, Draggable Rotation Pivot)
      if (event.smartHandleHit) {
        if (event.smartHandleHit.kind === 'pivot') {
          if ((event.detail ?? 0) >= 2) {
            return { customPivot: null, notice: 'Reset rotation pivot to selection center.', preventDefault: true };
          }
          return {
            session: {
              kind: 'smart-handle',
              pointerId: event.pointerId,
              handle: event.smartHandleHit,
              start: event.point,
              pivot: event.point,
              initialPivot: context.customPivot ?? null,
            },
            capturePointer: true,
            preventDefault: true,
          };
        }

        if (event.smartHandleHit.kind === 'corner-radius') {
          const targetId = event.smartHandleHit.nodeId;
          const target = context.selectableNodes.find(
            (node): node is RectNode | FrameNode =>
              node.id === targetId && (node.type === 'rect' || node.type === 'frame'),
          );
          if (target) {
            if (event.altKey || (event.detail ?? 0) >= 2) {
              const resetNode = { ...target, style: { ...target.style, radius: 0 } };
              return { commitNodes: [resetNode], selection: [target.id], preventDefault: true };
            }
            return {
              selection: [target.id],
              session: {
                kind: 'smart-handle',
                pointerId: event.pointerId,
                handle: event.smartHandleHit,
                start: event.point,
                node: target,
                hudLabel: `R: ${Math.round(target.style.radius ?? 0)}px`,
                hudPoint: event.point,
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }

        if (event.smartHandleHit.kind === 'path-corner-radius') {
          const targetId = event.smartHandleHit.nodeId;
          const ptIdx = event.smartHandleHit.pointIndex;
          const target = context.selectableNodes.find(
            (node): node is PathNode => node.id === targetId && node.type === 'path',
          );
          if (target && target.points[ptIdx]) {
            if ((event.detail ?? 0) >= 2) {
              const resetNode = event.shiftKey
                ? setAllPathCornerRadii(target, 0)
                : setAnchorCornerRadius(target, ptIdx, 0);
              return { commitNodes: [resetNode], selection: [target.id], preventDefault: true };
            }
            return {
              selection: [target.id],
              session: {
                kind: 'smart-handle',
                pointerId: event.pointerId,
                handle: event.smartHandleHit,
                start: event.point,
                node: target,
                hudLabel: `P${ptIdx + 1} R: ${Math.round(target.points[ptIdx].cornerRadius ?? 0)}px`,
                hudPoint: event.point,
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }

        if (event.smartHandleHit.kind === 'star-inner') {
          const targetId = event.smartHandleHit.nodeId;
          const target = context.selectableNodes.find(
            (node): node is PathNode => node.id === targetId && node.type === 'path' && node.shapeMeta?.kind === 'star',
          );
          if (target && target.shapeMeta?.kind === 'star') {
            return {
              selection: [target.id],
              session: {
                kind: 'smart-handle',
                pointerId: event.pointerId,
                handle: event.smartHandleHit,
                start: event.point,
                node: target,
                hudLabel: `Ratio: ${Math.round(target.shapeMeta.innerRatio * 100)}%`,
                hudPoint: event.point,
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }

        if (event.smartHandleHit.kind === 'autolayout-padding') {
          const targetId = event.smartHandleHit.nodeId;
          const target = context.selectableNodes.find((node) => node.id === targetId);
          if (target && isAutoLayoutContainer(target)) {
            const edge = event.smartHandleHit.edge;
            if ((event.detail ?? 0) >= 2) {
              const reset = computeScrubbedPadding(target.layout, edge, 0, 0, {
                altKey: event.altKey,
                shiftKey: event.shiftKey,
                resetZero: true,
              });
              const updatedNode: DesignNode = { ...target, layout: reset.nextLayout };
              const edgeLabel = event.shiftKey ? 'all padding' : event.altKey ? (edge === 'left' || edge === 'right' ? 'horizontal padding' : 'vertical padding') : `${edge} padding`;
              return {
                commitNodes: [updatedNode],
                selection: context.selectedNodeIds.length > 0 ? context.selectedNodeIds : [target.id],
                notice: `Reset ${edgeLabel} to 0px.`,
                preventDefault: true,
              };
            }
            const init = computeScrubbedPadding(target.layout, edge, 0, 0, {
              altKey: event.altKey,
              shiftKey: event.shiftKey,
            });
            return {
              session: {
                kind: 'smart-handle',
                pointerId: event.pointerId,
                handle: event.smartHandleHit,
                start: event.point,
                node: target,
                previewNode: target,
                hudLabel: init.hudLabel,
                hudPoint: event.point,
                activeEdges: init.activeEdges,
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }

        if (event.smartHandleHit.kind === 'autolayout-gap') {
          const targetId = event.smartHandleHit.nodeId;
          const target = context.selectableNodes.find((node) => node.id === targetId);
          if (target && isAutoLayoutContainer(target)) {
            const axis = event.smartHandleHit.axis;
            if ((event.detail ?? 0) >= 2) {
              const reset = computeScrubbedGap(target.layout, axis, 0, 0, {
                shiftKey: event.shiftKey,
                resetZero: true,
              });
              const updatedNode: DesignNode = { ...target, layout: reset.nextLayout };
              return {
                commitNodes: [updatedNode],
                selection: context.selectedNodeIds.length > 0 ? context.selectedNodeIds : [target.id],
                notice: `Reset ${reset.hudLabel.split(':')[0].toLowerCase()} to 0px.`,
                preventDefault: true,
              };
            }
            const init = computeScrubbedGap(target.layout, axis, 0, 0, {
              shiftKey: event.shiftKey,
            });
            return {
              session: {
                kind: 'smart-handle',
                pointerId: event.pointerId,
                handle: event.smartHandleHit,
                start: event.point,
                node: target,
                previewNode: target,
                hudLabel: init.hudLabel,
                hudPoint: event.point,
                activeGapAxes: init.activeAxes,
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }
      }

      // Direct Selection (A): live rotation-safe vector anchor & Bezier handle editing!
      if (exactLayer && event.anchorHit) {
        // Hit-testing uses layout-resolved Canvas nodes, but edits must start from
        // the canonical AST node. Committing a resolved clone would normalize layout
        // geometry into the document and make the previous state impossible to undo
        // back to its original representation.
        const hitPathId = event.anchorHit.nodeId;
        const canonicalDocument = context.canonicalDocument ?? context.document;
        const pathNode =
          canonicalDocument.nodes.find(
            (node): node is PathNode => node.id === hitPathId && node.type === 'path',
          ) ??
          context.selectableNodes.find(
            (node): node is PathNode => node.id === hitPathId && node.type === 'path',
          );
        if (pathNode) {
          const hitContourId = event.anchorHit.contourId ?? MAIN_CONTOUR_ID;
          const resolved = event.anchorHit.pointId
            ? findAnchorByRef(pathNode, { contourId: hitContourId, pointId: event.anchorHit.pointId })
            : (() => {
                const contour = getPathContours(pathNode).find((c) => c.contourId === hitContourId);
                if (!contour) return null;
                const pt = contour.points[event.anchorHit.pointIndex];
                return pt ? { contour, pointIndex: event.anchorHit.pointIndex, point: pt } : null;
              })();
          if (resolved) {
            const anchorRef: AnchorRef = {
              nodeId: pathNode.id,
              contourId: resolved.contour.contourId,
              pointId: resolved.point.id,
            };
            const activeAnchor = {
              nodeId: pathNode.id,
              contourId: anchorRef.contourId,
              pointId: anchorRef.pointId,
              pointIndex: resolved.pointIndex,
            };
            // Match object selection: Shift and Ctrl/Cmd all toggle membership.
            // Alt only edits the point when no selection modifier is held.
            const togglesAnchorSelection = event.shiftKey || event.ctrlKey || event.metaKey;
            const altPendingToggle =
              event.anchorHit.part === 'anchor' && Boolean(event.altKey) && !togglesAnchorSelection;
            const existingAnchors = context.selectedAnchors ?? [];
            const alreadySelected = existingAnchors.some((ref) => isSameAnchorRef(ref, anchorRef));

            if (event.anchorHit.part === 'anchor' && togglesAnchorSelection) {
              // Keep the current multi-selection alive through pointer movement. A modifier
              // click removes a selected Anchor on release; a modifier drag moves the set.
              const nextAnchors: AnchorRef[] = alreadySelected
                ? [...existingAnchors]
                : [...existingAnchors, anchorRef];
              const nodeIds = resolveAnchorSelectionNodes(nextAnchors, pathNode.id, context.canvasNodes);
              const multiNodeIdSet = new Set(nodeIds);
              const nodeById =
                context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
              const multiNodes = (context.canonicalDocument ?? context.document).nodes.filter(
                (n): n is PathNode =>
                  n.type === 'path' &&
                  multiNodeIdSet.has(n.id) &&
                  !isNodeEffectivelyLocked(n, nodeById, context.layerStates),
              );
              return {
                selection: nodeIds,
                selectedAnchors: nextAnchors,
                activeAnchor,
                session: {
                  kind: 'anchor-edit',
                  pointerId: event.pointerId,
                  node: pathNode,
                  pointIndex: resolved.pointIndex,
                  anchorRef,
                  part: event.anchorHit.part,
                  start: event.point,
                  startClientX: event.clientX,
                  startClientY: event.clientY,
                  screenToWorldAtStart: event.screenToWorldMatrix,
                  selectedAnchors: nextAnchors,
                  ...(multiNodes.length > 0 ? { multiNodes } : {}),
                  ...(alreadySelected ? { toggleAnchorOnClick: true } : {}),
                  zoomAtStart: context.zoom,
                  ...(altPendingToggle ? { altPendingToggle: true, passedDeadzone: false } : {}),
                },
                capturePointer: true,
                preventDefault: true,
              };
            }

            if (event.anchorHit.part === 'anchor' && !togglesAnchorSelection && alreadySelected && existingAnchors.length > 1) {
              const nextAnchors: AnchorRef[] = [...existingAnchors];
              const nodeIds = resolveAnchorSelectionNodes(nextAnchors, pathNode.id, context.canvasNodes);
              const multiNodeIdSet = new Set(nodeIds);
              const nodeById =
                context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
              const multiNodes = (context.canonicalDocument ?? context.document).nodes.filter(
                (n): n is PathNode =>
                  n.type === 'path' &&
                  multiNodeIdSet.has(n.id) &&
                  !isNodeEffectivelyLocked(n, nodeById, context.layerStates),
              );
              return {
                selection: nodeIds,
                selectedAnchors: nextAnchors,
                activeAnchor,
                session: {
                  kind: 'anchor-edit',
                  pointerId: event.pointerId,
                  node: pathNode,
                  pointIndex: resolved.pointIndex,
                  anchorRef,
                  part: event.anchorHit.part,
                  start: event.point,
                  startClientX: event.clientX,
                  startClientY: event.clientY,
                  screenToWorldAtStart: event.screenToWorldMatrix,
                  selectedAnchors: nextAnchors,
                  ...(multiNodes.length > 0 ? { multiNodes } : {}),
                  collapseToSingleOnClick: true,
                  zoomAtStart: context.zoom,
                  ...(altPendingToggle ? { altPendingToggle: true, passedDeadzone: false } : {}),
                },
                capturePointer: true,
                preventDefault: true,
              };
            }

            return {
              selection: [pathNode.id],
              selectedAnchors: [anchorRef],
              activeAnchor,
              session: {
                kind: 'anchor-edit',
                pointerId: event.pointerId,
                node: pathNode,
                pointIndex: resolved.pointIndex,
                anchorRef,
                part: event.anchorHit.part,
                start: event.point,
                startClientX: event.clientX,
                startClientY: event.clientY,
                  screenToWorldAtStart: event.screenToWorldMatrix,
                zoomAtStart: context.zoom,
                ...(altPendingToggle ? { altPendingToggle: true, passedDeadzone: false } : {}),
              },
              capturePointer: true,
              preventDefault: true,
            };
          }
        }
      }

      // Corner rotation zone (orbits around custom pivot, active 9-point Reference Origin, or bounds center)
      if (event.rotateHandle && context.selectionBounds && context.selectedNodes.length) {
        const nodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
        const visualBounds =
          getVisualSelectionBounds(context.selectedNodes, nodeById) ?? context.selectionBounds;
        const singleSelected = context.selectedNodes.length === 1 ? context.selectedNodes[0] : null;
        const pivot =
          context.customPivot ??
          (singleSelected
            ? applyMatrixToPoint(
                computeNodeWorldMatrix(singleSelected, nodeById),
                resolveNodePivot(singleSelected),
              )
            : resolveOriginPointInBox(visualBounds, 'center'));
        const startAngle = computeAngleDeg(pivot, event.point);
        const rotatingNodes = resolveTransformScopeNodes(
          context.selectedNodeIds,
          context.canvasNodes,
          context.selectableNodes,
          exactLayer,
        );
        return {
          session: {
            kind: 'select-transform',
            pointerId: event.pointerId,
            mode: 'rotate',
            start: event.point,
            nodes: rotatingNodes.length > 0 ? rotatingNodes : context.selectedNodes,
            bounds: visualBounds,
            ids: (rotatingNodes.length > 0 ? rotatingNodes : context.selectedNodes).map((n) => n.id),
            selectionIds: [...context.selectedNodeIds],
            pivot,
            startAngle,
            currentAngle: 0,
          },
          capturePointer: true,
          preventDefault: true,
        };
      }

      if (event.resizeHandle && context.selectionBounds && context.selectedNodes.length) {
        const nodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
        const visualBounds =
          getVisualSelectionBounds(context.selectedNodes, nodeById) ?? context.selectionBounds;
        const resizingNodes = resolveResizeScopeNodes(
          context.selectedNodeIds,
          context.canvasNodes,
          context.selectableNodes,
          exactLayer,
          uniformScale,
          context.layerStates,
        );
        const unlockedSelected = context.selectedNodes.filter(
          (node) => !isNodeEffectivelyLocked(node, nodeById, context.layerStates),
        );
        const targetNodes = resizingNodes.length > 0 ? resizingNodes : unlockedSelected;
        if (targetNodes.length === 0) return {};
        const affineResizeRoot = !uniformScale && context.selectedNodes.length === 1
          ? context.selectedNodes[0]
          : null;
        const affineWorldMatrix = affineResizeRoot
          ? computeNodeWorldMatrix(affineResizeRoot, nodeById)
          : null;
        const affineWorldToLocal = affineWorldMatrix ? invertMatrixConditionAware(affineWorldMatrix) : null;
        const affineLinearScale = affineWorldMatrix
          ? Math.max(
              Math.abs(affineWorldMatrix[0]),
              Math.abs(affineWorldMatrix[1]),
              Math.abs(affineWorldMatrix[2]),
              Math.abs(affineWorldMatrix[3]),
            )
          : 0;
        const affineAxisEps = affineLinearScale * 1e-5;
        const affineNeedsLocalResize = Boolean(
          affineWorldMatrix &&
          affineWorldToLocal &&
          (
            // Rotation/shear needs local-axis resizing; negative diagonal bases
            // also need it because a local east/south handle may be on the
            // opposite world-AABB side after a mirror or 180° transform.
            Math.abs(affineWorldMatrix[1]) > affineAxisEps ||
            Math.abs(affineWorldMatrix[2]) > affineAxisEps ||
            affineWorldMatrix[0] < -affineAxisEps ||
            affineWorldMatrix[3] < -affineAxisEps
          ),
        );
        const resizeLocalBounds = affineNeedsLocalResize && affineResizeRoot
          ? getVisualSelectionLocalBounds(affineResizeRoot)
          : undefined;
        const resizeSnapHandle = affineNeedsLocalResize && affineWorldMatrix
          ? resolveAffineResizeSnapHandle(event.resizeHandle, affineWorldMatrix)
          : undefined;
        return {
          session: {
            kind: 'select-transform',
            pointerId: event.pointerId,
            mode: 'resize',
            start: event.point,
            nodes: targetNodes,
            bounds: visualBounds,
            ids: targetNodes.map((n) => n.id),
            selectionIds: [...context.selectedNodeIds],
            handle: event.resizeHandle,
            ...(resizeLocalBounds && affineWorldToLocal && affineResizeRoot
              ? {
                  resizeLocalBounds,
                  resizeWorldToLocal: affineWorldToLocal,
                  resizeRootId: affineResizeRoot.id,
                  resizeSnapHandle,
                }
              : {}),
            uniformScale,
          },
          capturePointer: true,
          preventDefault: true,
        };
      }

      if (!event.targetNodeId) {
        return {
          activeAnchor: null,
          session: {
            kind: 'marquee-selection',
            pointerId: event.pointerId,
            start: event.point,
            current: event.point,
            additive: event.shiftKey,
            subtractive: event.ctrlKey || event.metaKey,
            initialIds: context.selectedNodeIds,
          },
          capturePointer: true,
          preventDefault: true,
        };
      }

      const hit = context.selectableNodes.find((node) => node.id === event.targetNodeId);
      if (!hit) return {};
      // Ctrl+Alt is reserved for explicit visual translation of in-flow layout children,
      // rather than being interpreted as the usual additive-selection gesture.
      const hitFlowNodeById = new Map(context.canvasNodes.map((node) => [node.id, node]));
      const hitIsFlowChild = isFlowChildInsideAutoLayout(hit, hitFlowNodeById);
      const visualOffsetModifier = hitIsFlowChild && event.altKey && (event.ctrlKey || event.metaKey || event.shiftKey);
      const toggleMulti = Boolean(
        ((event.ctrlKey || event.metaKey) && !visualOffsetModifier) || (event.shiftKey && !visualOffsetModifier),
      );
      const scope = exactLayer ? [hit.id] : getCanvasClickSelectionIds(context.canvasNodes, hit.id);
      const scopeSelected = scope.every((id) => context.selectedNodeIds.includes(id));

      // Double-clicking a layer drills directly into the exact child (e.g. inside a Group or Auto-Layout container).
      const doubleClickDrillIn =
        !exactLayer &&
        !toggleMulti &&
        (event.detail ?? 0) >= 2 &&
        (scope.length !== 1 || scope[0] !== hit.id || hit.type !== 'text');

      // Clicking an already-selected single nested child keeps that child selected instead of popping back up to its Group.
      const alreadySingleSelected =
        !toggleMulti &&
        context.selectedNodeIds.length === 1 &&
        context.selectedNodeIds[0] === hit.id;

      let nextIds: string[];
      if (toggleMulti && scopeSelected) {
        const removed = new Set(scope);
        nextIds = context.selectedNodeIds.filter((id) => !removed.has(id));
        return { selection: nextIds, activeAnchor: null, preventDefault: true };
      } else if (toggleMulti) {
        nextIds = [...new Set([...context.selectedNodeIds, ...scope])];
      } else if (doubleClickDrillIn || alreadySingleSelected) {
        nextIds = [hit.id];
      } else if (scopeSelected && context.selectedNodeIds.length > 1) {
        // Clicking an already-selected member of a multi-selection keeps the multi-selection intact for dragging!
        nextIds = context.selectedNodeIds;
      } else {
        nextIds = scope;
      }

      // Selection state stays strictly `nextIds`; transform scope expands descendants so Frames and Groups move intact.
      const moving = resolveTransformScopeNodes(
        nextIds,
        context.canvasNodes,
        context.selectableNodes,
        exactLayer,
      );
      const bounds = getBounds(moving);
      if (!moving.length || !bounds) return { selection: nextIds, preventDefault: true };

      // Resolve flow-child roots once so layout mode can reorder them and the explicit
      // Ctrl+Alt modifier can translate them without changing their slots.
      const movingIdSet = new Set(moving.map((n) => n.id));
      const movingRoots = moving.filter((n) => !n.parentId || !movingIdSet.has(n.parentId));
      let autoLayoutReorder:
        | {
            containerId: string;
            containerBounds: { x: number; y: number; width: number; height: number };
            slot: null;
            containerScopeNodes: DesignNode[];
          }
        | undefined;
      // V2.3: single or multiple flow children inside Stack/Grid drag freely via `visualOffset`
      // (slot, unselected siblings, gap/padding untouched) unless a single-child drag crosses a sibling midpoint.
      const flowNodeById = new Map(context.canvasNodes.map((n) => [n.id, n]));
      const flowLayoutDragRoots = uniformScale
        ? []
        : movingRoots.filter((root) => isFlowChildInsideAutoLayout(root, flowNodeById));
      const visualDragRoots = uniformScale
        ? []
        : resolveFlowChildVisualDragRoots(movingRoots, flowNodeById);
      const visualDragRoot = visualDragRoots[0] ?? null;
      const flowLayoutDragLocked = flowLayoutDragRoots.length > 0;
      if (
        movingRoots.length === 1 &&
        !uniformScale &&
        !event.altKey &&
        flowLayoutDragRoots.some((root) => root.id === movingRoots[0].id)
      ) {
        const dragRoot = movingRoots[0];
        if (dragRoot.parentId) {
          const parentContainer = context.canvasNodes.find((n) => n.id === dragRoot.parentId);
          if (isAutoLayoutContainer(parentContainer)) {
            const containerScopeNodes = resolveTransformScopeNodes(
              [parentContainer.id],
              context.canvasNodes,
              context.selectableNodes,
              false,
            );
            autoLayoutReorder = {
              containerId: parentContainer.id,
              containerBounds: {
                x: parentContainer.x,
                y: parentContainer.y,
                width: parentContainer.width,
                height: parentContainer.height,
              },
              slot: null,
              containerScopeNodes,
            };
          }
        }
      }

      return {
        selection: nextIds,
        activeAnchor: null,
        session: {
          kind: 'select-transform',
          pointerId: event.pointerId,
          mode: 'move',
          start: event.point,
          nodes: moving,
          bounds,
          ids: moving.map((n) => n.id),
          selectionIds: nextIds,
          uniformScale,
          cloneMode: event.altKey && !(event.ctrlKey || event.metaKey),
          ...(visualDragRoot ? { visualOffsetDrag: { rootId: visualDragRoot.id } } : {}),
          ...(flowLayoutDragLocked ? { flowLayoutDragLocked: true } : {}),
          ...(autoLayoutReorder ? { autoLayoutReorder } : {}),
        },
        capturePointer: true,
        preventDefault: true,
      };
    },

    onDoubleClick(event, context): CanvasToolTransition {
      if (!exactLayer || !event.anchorHit || event.anchorHit.part !== 'anchor') return {};
      const canonicalDocument = context.canonicalDocument ?? context.document;
      const pathNode =
        canonicalDocument.nodes.find(
          (node): node is PathNode => node.id === event.anchorHit?.nodeId && node.type === 'path',
        ) ??
        context.selectableNodes.find(
          (node): node is PathNode => node.id === event.anchorHit?.nodeId && node.type === 'path',
        );
      if (!pathNode) return { preventDefault: true };
      const contourId = event.anchorHit.contourId ?? MAIN_CONTOUR_ID;
      const resolved = event.anchorHit.pointId
        ? findAnchorByRef(pathNode, { contourId, pointId: event.anchorHit.pointId })
        : (() => {
            const contour = getPathContours(pathNode).find((item) => item.contourId === contourId);
            if (!contour) return null;
            const point = contour.points[event.anchorHit!.pointIndex];
            return point ? { contour, pointIndex: event.anchorHit!.pointIndex, point } : null;
          })();
      if (!resolved) return { preventDefault: true };
      const anchorRef: AnchorRef = {
        nodeId: pathNode.id,
        contourId: resolved.contour.contourId,
        pointId: resolved.point.id,
      };
      const toggled =
        toggleAnchorPointTypeByRef(pathNode, anchorRef) ??
        (anchorRef.contourId === MAIN_CONTOUR_ID
          ? toggleAnchorPointType(pathNode, resolved.pointIndex)
          : null);
      if (!toggled) return { preventDefault: true };
      return {
        commitNodes: [{ ...toggled, shapeMeta: undefined }],
        selection: [pathNode.id],
        selectedAnchors: [anchorRef],
        activeAnchor: {
          nodeId: pathNode.id,
          contourId: anchorRef.contourId,
          pointId: anchorRef.pointId,
          pointIndex: resolved.pointIndex,
        },
        preventDefault: true,
      };
    },

    onPointerMove(event, context): CanvasToolTransition {
      const transition = ((): CanvasToolTransition => {
        const session = context.session;
        if (!session || session.pointerId !== event.pointerId) return {};
      if (session.kind === 'marquee-selection') {
        return { session: { ...session, current: event.point }, preventDefault: true };
      }

      const unitsPerPx = getCanvasUnitsPerPixel(context);

      if (session.kind === 'smart-handle') {
        if (session.handle.kind === 'pivot') {
          const targets = context.selectionBounds ? [context.selectionBounds] : [];
          const snapped = event.ctrlKey || event.metaKey
            ? { point: event.point, snapped: false }
            : snapPointToTargets(event.point, targets, 10 * unitsPerPx);
          return {
            session: {
              ...session,
              pivot: snapped.point,
              hudLabel: snapped.snapped ? 'Pivot (Snapped)' : 'Pivot',
              hudPoint: snapped.point,
            },
            customPivot: snapped.point,
            preventDefault: true,
          };
        }

        if (session.handle.kind === 'corner-radius' && session.node && (session.node.type === 'rect' || session.node.type === 'frame')) {
          const inverseWorldMatrix = getNodeWorldToGeometryLocalMatrix(session.node, context);
          if (!inverseWorldMatrix) return { preventDefault: true };
          const localPt = worldPointToNodeGeometryLocal(inverseWorldMatrix, session.node, event.point);
          const nextRadius = computeCornerRadiusFromLocal(
            session.node,
            session.handle.corner,
            localPt,
            event.altKey,
          );
          const previewNode: RectNode | FrameNode = {
            ...session.node,
            style: { ...session.node.style, radius: nextRadius },
          };
          return {
            session: {
              ...session,
              previewNode,
              hudLabel: `R: ${nextRadius}px`,
              hudPoint: { x: event.point.x, y: event.point.y - 20 * unitsPerPx },
            },
            previewNodes: [previewNode],
            preventDefault: true,
          };
        }

        if (session.handle.kind === 'path-corner-radius' && session.node?.type === 'path') {
          const ptIdx = session.handle.pointIndex;
          const pt = session.node.points[ptIdx];
          if (pt) {
            const inverseWorldMatrix = getNodeWorldToGeometryLocalMatrix(session.node, context);
            if (!inverseWorldMatrix) return { preventDefault: true };
            const localPt = worldPointToNodeGeometryLocal(inverseWorldMatrix, session.node, event.point);
            const n = session.node.points.length;
            const prev = session.node.points[(ptIdx - 1 + n) % n];
            const next = session.node.points[(ptIdx + 1) % n];
            const lenPrev = Math.hypot(prev.x - pt.x, prev.y - pt.y);
            const lenNext = Math.hypot(next.x - pt.x, next.y - pt.y);
            const maxR = Math.max(0, Math.floor(Math.min(lenPrev, lenNext) * 0.48));
            const rawDist = Math.hypot(localPt.x - pt.x, localPt.y - pt.y);
            const nextRadius = Math.max(0, Math.min(maxR, Math.round(rawDist)));
            const previewNode = event.shiftKey
              ? setAllPathCornerRadii(session.node, nextRadius)
              : setAnchorCornerRadius(session.node, ptIdx, nextRadius);
            return {
              session: {
                ...session,
                previewNode,
                hudLabel: event.shiftKey ? `All R: ${nextRadius}px` : `P${ptIdx + 1} R: ${nextRadius}px`,
                hudPoint: { x: event.point.x, y: event.point.y - 20 * unitsPerPx },
              },
              previewNodes: [previewNode],
              preventDefault: true,
            };
          }
        }

        if (session.handle.kind === 'star-inner' && session.node?.type === 'path' && session.node.shapeMeta?.kind === 'star') {
          const inverseWorldMatrix = getNodeWorldToGeometryLocalMatrix(session.node, context);
          if (!inverseWorldMatrix) return { preventDefault: true };
          const localPt = worldPointToNodeGeometryLocal(inverseWorldMatrix, session.node, event.point);
          const nextRatio = computeStarInnerRatioFromLocal(session.node, localPt);
          const previewNode = updateParametricPathNode(session.node, {
            kind: 'star',
            spikes: session.node.shapeMeta.spikes,
            innerRatio: nextRatio,
          });
          return {
            session: {
              ...session,
              previewNode,
              hudLabel: `Ratio: ${Math.round(nextRatio * 100)}%`,
              hudPoint: { x: event.point.x, y: event.point.y - 20 * unitsPerPx },
            },
            previewNodes: [previewNode],
            preventDefault: true,
          };
        }

        if (session.handle.kind === 'autolayout-padding' && session.node && isAutoLayoutContainer(session.node)) {
          const dx = event.point.x - session.start.x;
          const dy = event.point.y - session.start.y;
          const result = computeScrubbedPadding(session.node.layout, session.handle.edge, dx, dy, {
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            snapKey: event.ctrlKey || event.metaKey,
          });
          const updatedContainer: DesignNode = { ...session.node, layout: result.nextLayout };
          const livePreview = buildAutoLayoutScrubPreviewNodes(
            context.document.nodes,
            updatedContainer,
            context.designTokens,
            context.document.width,
          );
          return {
            session: {
              ...session,
              previewNode: updatedContainer,
              previewNodes: livePreview,
              hudLabel: result.hudLabel,
              hudPoint: { x: event.point.x, y: event.point.y - 18 * unitsPerPx },
              activeEdges: result.activeEdges,
            },
            previewNodes: livePreview,
            preventDefault: true,
          };
        }

        if (session.handle.kind === 'autolayout-gap' && session.node && isAutoLayoutContainer(session.node)) {
          const dx = event.point.x - session.start.x;
          const dy = event.point.y - session.start.y;
          const result = computeScrubbedGap(session.node.layout, session.handle.axis, dx, dy, {
            shiftKey: event.shiftKey,
            snapKey: event.ctrlKey || event.metaKey,
          });
          const updatedContainer: DesignNode = { ...session.node, layout: result.nextLayout };
          const livePreview = buildAutoLayoutScrubPreviewNodes(
            context.document.nodes,
            updatedContainer,
            context.designTokens,
            context.document.width,
          );
          return {
            session: {
              ...session,
              previewNode: updatedContainer,
              previewNodes: livePreview,
              hudLabel: result.hudLabel,
              hudPoint: { x: event.point.x, y: event.point.y - 18 * unitsPerPx },
              activeGapAxes: result.activeAxes,
            },
            previewNodes: livePreview,
            preventDefault: true,
          };
        }

        return {};
      }

      if (session.kind === 'anchor-edit') {
        const anchorScreenDistance = getAnchorScreenDistance(
          session.start,
          session.startClientX,
          session.startClientY,
          event,
          session.zoomAtStart ?? context.zoom ?? 1,
        );
        let passedDeadzone = session.passedDeadzone ?? false;
        if (!passedDeadzone && anchorScreenDistance < 4) {
          return { session, preventDefault: true };
        }
        passedDeadzone = true;
        if (
          session.part === 'anchor' &&
          session.selectedAnchors &&
          session.selectedAnchors.length > 1 &&
          session.multiNodes &&
          session.multiNodes.length > 0 &&
          !session.altPendingToggle
        ) {
          const dx = event.point.x - session.start.x;
          const dy = event.point.y - session.start.y;
          const previewNodes: PathNode[] = [];
          let primaryPreview: PathNode | undefined;
          for (const origNode of session.multiNodes) {
            const invMatrix = getNodeWorldToGeometryLocalMatrix(origNode, context);
            if (!invMatrix) {
              previewNodes.push(origNode);
              if (origNode.id === session.node.id) primaryPreview = origNode;
              continue;
            }
            const ldx = invMatrix[0] * dx + invMatrix[2] * dy;
            const ldy = invMatrix[1] * dx + invMatrix[3] * dy;
            const byContour = new Map<string, Set<string>>();
            for (const ref of session.selectedAnchors) {
              if (ref.nodeId !== origNode.id) continue;
              let set = byContour.get(ref.contourId);
              if (!set) {
                set = new Set<string>();
                byContour.set(ref.contourId, set);
              }
              set.add(ref.pointId);
            }
            let currentNode: PathNode = origNode;
            for (const [contourId, pointIds] of byContour) {
              const mapped = mapPathContour(currentNode, contourId, (contour) =>
                contour.points.map((pt) => {
                  if (!pointIds.has(pt.id)) return pt;
                  return {
                    ...pt,
                    x: Math.round((pt.x + ldx) * 100) / 100,
                    y: Math.round((pt.y + ldy) * 100) / 100,
                    ...(pt.handleIn
                      ? {
                          handleIn: {
                            x: Math.round((pt.handleIn.x + ldx) * 100) / 100,
                            y: Math.round((pt.handleIn.y + ldy) * 100) / 100,
                          },
                        }
                      : {}),
                    ...(pt.handleOut
                      ? {
                          handleOut: {
                            x: Math.round((pt.handleOut.x + ldx) * 100) / 100,
                            y: Math.round((pt.handleOut.y + ldy) * 100) / 100,
                          },
                        }
                      : {}),
                  };
                }),
              );
              if (mapped) currentNode = mapped;
            }
            const normalized = normalizePathNode({ ...currentNode, shapeMeta: undefined });
            previewNodes.push(normalized);
            if (origNode.id === session.node.id) primaryPreview = normalized;
          }
          return {
            session: {
              ...session,
              passedDeadzone: true,
              previewNode: primaryPreview ?? previewNodes[0],
              previewNodes,
            },
            previewNodes,
            preventDefault: true,
          };
        }

        const inverseWorldMatrix = getNodeWorldToGeometryLocalMatrix(session.node, context);
        if (!inverseWorldMatrix) return { preventDefault: true };
        const localDelta = applyMatrixToVector(inverseWorldMatrix, {
          x: event.point.x - session.start.x,
          y: event.point.y - session.start.y,
        });
        const localPointer = worldPointToNodeGeometryLocal(inverseWorldMatrix, session.node, event.point);
        const targetContourId = session.anchorRef?.contourId ?? MAIN_CONTOUR_ID;
        const targetPointId = session.anchorRef?.pointId;
        const isAltHandleBreak = Boolean(session.altPendingToggle && passedDeadzone);
        const updatedNode = mapPathContour(session.node, targetContourId, (contour) =>
          contour.points.map((pt, index) => {
            const isTarget = targetPointId ? pt.id === targetPointId : index === session.pointIndex;
            if (!isTarget) return pt;
            const localX = Math.round(localPointer.x * 100) / 100;
            const localY = Math.round(localPointer.y * 100) / 100;
            if (isAltHandleBreak) {
              return {
                ...pt,
                pointType: 'corner' as const,
                handleOut: { x: localX, y: localY },
              };
            }
            if (session.part === 'anchor') {
              return {
                ...pt,
                x: Math.round((pt.x + localDelta.x) * 100) / 100,
                y: Math.round((pt.y + localDelta.y) * 100) / 100,
                ...(pt.handleIn ? { handleIn: { x: Math.round((pt.handleIn.x + localDelta.x) * 100) / 100, y: Math.round((pt.handleIn.y + localDelta.y) * 100) / 100 } } : {}),
                ...(pt.handleOut ? { handleOut: { x: Math.round((pt.handleOut.x + localDelta.x) * 100) / 100, y: Math.round((pt.handleOut.y + localDelta.y) * 100) / 100 } } : {}),
              };
            }
            if (session.part === 'handle-out') {
              const mirror = !event.altKey && pt.pointType !== 'corner';
              return {
                ...pt,
                handleOut: { x: localX, y: localY },
                ...(mirror ? { handleIn: { x: Math.round((pt.x * 2 - localX) * 100) / 100, y: Math.round((pt.y * 2 - localY) * 100) / 100 } } : {}),
                pointType: event.altKey ? ('corner' as const) : pt.pointType,
              };
            }
            const mirror = !event.altKey && pt.pointType !== 'corner';
            return {
              ...pt,
              handleIn: { x: localX, y: localY },
              ...(mirror ? { handleOut: { x: Math.round((pt.x * 2 - localX) * 100) / 100, y: Math.round((pt.y * 2 - localY) * 100) / 100 } } : {}),
              pointType: event.altKey ? ('corner' as const) : pt.pointType,
            };
          }),
        );
        if (!updatedNode) return { preventDefault: true };
        const previewNode = normalizePathNode({ ...updatedNode, shapeMeta: undefined });
        return {
          session: { ...session, passedDeadzone, previewNode },
          previewNodes: [previewNode],
          preventDefault: true,
        };
      }

      if (session.kind !== 'select-transform') return {};

      if (session.mode === 'rotate') {
        const nodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
        const pivot = session.pivot ?? {
          x: session.bounds.x + session.bounds.width / 2,
          y: session.bounds.y + session.bounds.height / 2,
        };
        let deltaAngle = computeAngleDeg(pivot, event.point) - (session.startAngle ?? 0);
        if (event.shiftKey) {
          deltaAngle = Math.round(deltaAngle / 15) * 15;
        }
        const roundedDelta = Math.round(deltaAngle * 10) / 10;
        const previewNodes = rotateNodesAroundPivot(session.nodes, roundedDelta, pivot, nodeById);
        return {
          session: { ...session, currentAngle: roundedDelta, previewNodes, snapLock: null },
          previewNodes,
          guides: [],
          preventDefault: true,
        };
      }

      let dx = event.point.x - session.start.x;
      let dy = event.point.y - session.start.y;
      const deadzone = Math.min(0.25, 0.25 * unitsPerPx);
      if (Math.abs(dx) + Math.abs(dy) < deadzone && !session.previewNodes) return {};

      const visualOffsetModifier = Boolean(
        session.flowLayoutDragLocked &&
        session.visualOffsetDrag &&
        event.altKey &&
        (event.ctrlKey || event.metaKey || event.shiftKey),
      );
      const bypassSnap = event.ctrlKey || event.metaKey;
      const artboardWidth = context.effectiveDocWidth ?? context.document.width;
      const artboard = { x: 0, y: 0, width: artboardWidth, height: context.document.height };
      const snapProfile = context.workspace === 'component' ? 'component' : 'main';

      if (session.mode === 'resize' && session.handle) {
        const isCorner =
          session.handle === 'nw' ||
          session.handle === 'ne' ||
          session.handle === 'se' ||
          session.handle === 'sw';
        const selectedResizeIds = new Set(session.selectionIds ?? session.ids);
        const nodeLocksAspect = session.nodes.some(
          (node) => selectedResizeIds.has(node.id) && Boolean(node.aspectRatioLocked),
        );
        const selectedLine = context.selectedNodes.length === 1 &&
          context.selectedNodes[0].type === 'path' &&
          (context.selectedNodes[0].pathKind === 'line' || context.selectedNodes[0].pathKind === 'arrow');
        const aspectBounds = session.resizeLocalBounds ?? session.bounds;
        const aspectScaleBasis = selectedLine
          ? Math.max(1, Math.hypot(aspectBounds.width, aspectBounds.height))
          : undefined;
        const lockAspect =
          isCorner || Boolean(session.uniformScale) || event.shiftKey || nodeLocksAspect || selectedLine;
        const affineResize = Boolean(
          session.resizeLocalBounds &&
          session.resizeWorldToLocal &&
          session.resizeRootId &&
          !session.uniformScale,
        );
        const mappedSnapHandle = affineResize ? session.resizeSnapHandle ?? null : null;
        const nodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
        const resizeRoot = affineResize
          ? session.nodes.find((node) => node.id === session.resizeRootId)
          : undefined;
        const rawAffineDelta = affineResize && session.resizeWorldToLocal
          ? applyMatrixToVector(session.resizeWorldToLocal, { x: dx, y: dy })
          : { x: dx, y: dy };
        const snappedResize = affineResize && !mappedSnapHandle && resizeRoot && session.resizeLocalBounds
          ? solveAffineResizeSnap({
              bounds: session.resizeLocalBounds,
              handle: session.handle,
              dx: rawAffineDelta.x,
              dy: rawAffineDelta.y,
              artboard,
              resizeRoot,
              worldMatrix: computeNodeWorldMatrix(resizeRoot, nodeById),
              movingNodes: session.nodes,
              profile: snapProfile,
              canvasUnitsPerPixel: unitsPerPx,
              bypass: bypassSnap,
              lockAspect,
              fromCenter: event.altKey,
              spatialIndex: context.spatialIndex,
              nodeById,
              layerStates: context.layerStates,
              otherNodes: context.otherNodes,
              allNodes: context.canvasNodes,
              childrenByParent: context.childrenByParent,
              excludeIds: session.ids,
              previousLock: bypassSnap ? null : session.snapLock,
            })
          : affineResize && !mappedSnapHandle
            ? { dx, dy, guides: [], nextLock: null }
            : solveResizeSnap({
                bounds: session.bounds,
                handle: mappedSnapHandle ?? session.handle,
                dx,
                dy,
                artboard,
                movingNodes: session.nodes,
                profile: snapProfile,
                canvasUnitsPerPixel: unitsPerPx,
                bypass: bypassSnap,
                lockAspect,
                fromCenter: event.altKey,
                spatialIndex: context.spatialIndex,
                nodeById,
                layerStates: context.layerStates,
                otherNodes: context.otherNodes,
                allNodes: context.canvasNodes,
                childrenByParent: context.childrenByParent,
                excludeIds: session.ids,
                previousLock: bypassSnap ? null : session.snapLock,
              });
        const affineDelta = affineResize && session.resizeWorldToLocal
          ? applyMatrixToVector(session.resizeWorldToLocal, {
              x: snappedResize.dx,
              y: snappedResize.dy,
            })
          : { x: snappedResize.dx, y: snappedResize.dy };
        const singleSelectedRoot =
          context.selectedNodes.length === 1 ? context.selectedNodes[0] : null;
        const activePivot = context.customPivot ?? undefined;
        // Canonical pivot priority:
        // 1. Active Custom Canvas Pivot
        // 2. Selected single node's persisted customPivot (mapped to world space)
        // 3. Selected single node's persisted 9-point Reference Origin
        // 4. Default Center for Scale Tool (K), Alt modifier, or multi-selection
        const nodeCustomWorldPivot =
          !activePivot && singleSelectedRoot?.customPivot
            ? applyMatrixToPoint(
                computeNodeWorldMatrix(singleSelectedRoot, nodeById),
                resolveNodePivot(singleSelectedRoot),
              )
            : undefined;
        const resolvedPivot = activePivot ?? nodeCustomWorldPivot;
        const resolvedOrigin = !resolvedPivot
          ? singleSelectedRoot?.transformOrigin
            ? singleSelectedRoot.transformOrigin
            : session.uniformScale
              ? 'center'
              : undefined
          : undefined;
        const localResolvedPivot = affineResize && resolvedPivot && session.resizeWorldToLocal
          ? applyMatrixToPoint(session.resizeWorldToLocal, resolvedPivot)
          : resolvedPivot;
        const singleFlowParent = singleSelectedRoot?.parentId
          ? nodeById.get(singleSelectedRoot.parentId)
          : undefined;
        const centerAlignedAxes = singleSelectedRoot
          ? getCenterAlignedResizeAxes(singleSelectedRoot, singleFlowParent)
          : { centerX: false, centerY: false };
        const affineFromCenter = event.altKey && !resolvedOrigin && !localResolvedPivot;
        const worldFromCenter = event.altKey && !resolvedOrigin && !resolvedPivot;
        const effectiveAffineDx =
          !affineFromCenter && centerAlignedAxes.centerX ? affineDelta.x * 2 : affineDelta.x;
        const effectiveAffineDy =
          !affineFromCenter && centerAlignedAxes.centerY ? affineDelta.y * 2 : affineDelta.y;
        const effectiveWorldDx =
          !worldFromCenter && centerAlignedAxes.centerX ? snappedResize.dx * 2 : snappedResize.dx;
        const effectiveWorldDy =
          !worldFromCenter && centerAlignedAxes.centerY ? snappedResize.dy * 2 : snappedResize.dy;
        const resizedRawInitial = affineResize && resizeRoot && session.resizeLocalBounds
          ? resizeNodes(
              session.nodes,
              session.resizeLocalBounds,
              session.handle,
              effectiveAffineDx,
              effectiveAffineDy,
              {
                fromCenter: affineFromCenter,
                constrainAspect: event.shiftKey || nodeLocksAspect || selectedLine,
                ...(aspectScaleBasis !== undefined ? { aspectScaleBasis } : {}),
                ...(localResolvedPivot ? { pivot: localResolvedPivot, pivotSpace: 'parent-local' as const } : {}),
                ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
                boundsSpace: 'parent-local',
                deltaSpace: 'parent-local',
                nodeById,
              },
            )
          : resizeNodes(
              session.nodes,
              session.bounds,
              session.handle,
              effectiveWorldDx,
              effectiveWorldDy,
              {
                uniformScale: Boolean(session.uniformScale),
                fromCenter: worldFromCenter,
                constrainAspect: event.shiftKey || nodeLocksAspect || selectedLine,
                ...(aspectScaleBasis !== undefined ? { aspectScaleBasis } : {}),
                ...(resolvedPivot ? { pivot: resolvedPivot } : {}),
                ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
                nodeById,
              },
            );
        const resizedRaw = affineResize && resizeRoot
          ? resizedRawInitial.map((node) => node.id === resizeRoot.id
              ? preserveAffineResizeAnchor(resizeRoot, node, session.handle!, nodeById, {
                  fromCenter: event.altKey && !resolvedOrigin && !localResolvedPivot,
                  pivot: localResolvedPivot,
                  origin: resolvedOrigin,
                })
              : node)
          : resizedRawInitial;
        const affectsWidth = session.handle !== 'n' && session.handle !== 's';
        const affectsHeight = session.handle !== 'e' && session.handle !== 'w';
        const previewNodes = session.uniformScale
          ? resizedRaw
          : buildFrameResizeReflowPreview(context, session, resizedRaw, affectsWidth, affectsHeight);
        const previewMap = new Map(nodeById);
        for (const p of previewNodes) previewMap.set(p.id, p);
        const selectedPreviewNodes = previewNodes.filter((node) =>
          (session.selectionIds ?? session.ids).includes(node.id),
        );
        const nextBounds = getVisualSelectionBounds(selectedPreviewNodes, previewMap)
          ?? getBounds(selectedPreviewNodes);
        const scaleHud =
          session.uniformScale && previewNodes.length === 1
            ? `${Math.round((previewNodes[0].scaleX ?? 1) * 100)}%`
            : nextBounds
              ? `${Math.round(nextBounds.width)} × ${Math.round(nextBounds.height)}`
              : undefined;
        return {
          session: {
            ...session,
            previewNodes,
            snapLock: snappedResize.nextLock,
            hudLabel: scaleHud,
          },
          previewNodes,
          guides: snappedResize.guides,
          preventDefault: true,
        };
      }

      // Shift locks Move strictly to dominant horizontal or vertical axis, except for the snap-aware visual-translate gesture.
      let lockAxis: 'x' | 'y' | null = null;
      if (event.shiftKey && !visualOffsetModifier) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          dy = 0;
          lockAxis = 'x';
        } else {
          dx = 0;
          lockAxis = 'y';
        }
      }

      // Alt remains the established clone gesture for freeform/root selections.
      // Ctrl+Alt translates Stack/Grid children without snapping; Alt+Shift preserves snapping.
      const cloneMode = Boolean(event.altKey && !visualOffsetModifier);

      // In normal layout mode, in-flow Stack/Grid children are moved by reordering their
      // sibling slot. Ctrl+Alt+Drag explicitly opts into visual translation instead.
      if (!cloneMode && !visualOffsetModifier && session.autoLayoutReorder) {
        const initialScope = session.autoLayoutReorder.containerScopeNodes;
        const parentContainer =
          initialScope?.find((n) => n.id === session.autoLayoutReorder?.containerId) ??
          context.canvasNodes.find((n) => n.id === session.autoLayoutReorder?.containerId);
        const sessionIdSet = new Set(session.nodes.map((n) => n.id));
        const dragRoot = session.nodes.find((n) => !n.parentId || !sessionIdSet.has(n.parentId));
        if (parentContainer && dragRoot) {
          const reorderNodeById =
            context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
          const reorderSlot = resolveAutoLayoutReorder(
            parentContainer,
            dragRoot,
            event.point,
            initialScope && initialScope.length > 0 ? initialScope : context.canvasNodes,
            context.layerStates ?? undefined,
            undefined,
            reorderNodeById,
          );
          if (reorderSlot) {
            const reorderLocalDelta = dragRoot.parentId
              ? worldDeltaToParentLocal(
                  computeAncestorChainMatrix(dragRoot, reorderNodeById),
                  { x: dx, y: dy },
                ) ?? { x: dx, y: dy }
              : { x: dx, y: dy };
            const ghostRoot: DesignNode = {
              ...dragRoot,
              x: Math.round((dragRoot.x + reorderLocalDelta.x) * 100) / 100,
              y: Math.round((dragRoot.y + reorderLocalDelta.y) * 100) / 100,
            };
            const liveSiblings = buildAutoLayoutReorderPreviewNodes(
              context.document.nodes,
              ghostRoot,
              reorderSlot,
              context.designTokens,
              artboardWidth,
            );
            // Offset any nested children of `dragRoot` along with `ghostRoot`
            const liveById = new Map(liveSiblings.map((n) => [n.id, n]));
            for (const movedNode of session.nodes) {
              if (movedNode.id !== dragRoot.id) {
                liveById.set(movedNode.id, {
                  ...movedNode,
                  x: Math.round((movedNode.x + reorderLocalDelta.x) * 100) / 100,
                  y: Math.round((movedNode.y + reorderLocalDelta.y) * 100) / 100,
                });
              }
            }
            const previewNodes = Array.from(liveById.values());
            return {
              session: {
                ...session,
                cloneMode: false,
                previewNodes,
                snapLock: null,
                hudLabel: undefined,
                autoLayoutReorder: {
                  ...session.autoLayoutReorder,
                  containerBounds: getWorldBounds([parentContainer], reorderNodeById) ?? {
                    x: parentContainer.x,
                    y: parentContainer.y,
                    width: parentContainer.width,
                    height: parentContainer.height,
                  },
                  containerCorners: transformBoxToWorldCorners(
                    {
                      x: parentContainer.x,
                      y: parentContainer.y,
                      width: parentContainer.width,
                      height: parentContainer.height,
                    },
                    computeNodeWorldMatrix(parentContainer, reorderNodeById),
                  ),
                  slot: reorderSlot,
                },
              },
              previewNodes,
              previewCreateNodes: null,
              guides: [],
              preventDefault: true,
            };
          }
        }
      }

      if (!cloneMode && visualOffsetModifier && session.visualOffsetDrag) {
        const nodeById = new Map(context.canvasNodes.map((n) => [n.id, n]));
        const sessionIdSet = new Set(session.nodes.map((n) => n.id));
        const sessionRoots = session.nodes.filter((n) => !n.parentId || !sessionIdSet.has(n.parentId));
        const flowRoots = resolveFlowChildVisualDragRoots(sessionRoots, nodeById);
        const targetRoots =
          flowRoots.length > 0
            ? flowRoots
            : session.nodes.filter((n) => n.id === session.visualOffsetDrag?.rootId);
        if (targetRoots.length > 0) {
          const snapped = solveTranslationSnap({
            movingNodes: targetRoots,
            dx,
            dy,
            artboard,
            profile: snapProfile,
            canvasUnitsPerPixel: unitsPerPx,
            bypass: bypassSnap,
            lockAxis,
            spatialIndex: context.spatialIndex,
            nodeById: context.staticNodeById,
            layerStates: context.layerStates,
            otherNodes: context.otherNodes,
            allNodes: context.canvasNodes,
            childrenByParent: context.childrenByParent,
            excludeIds: session.ids,
            previousLock: bypassSnap ? null : session.snapLock,
          });
          const previewNodes = targetRoots.map((root) =>
            applyWorldDeltaToVisualOffset(root, nodeById, snapped.dx, snapped.dy),
          );
          return {
            session: {
              ...session,
              cloneMode: false,
              previewNodes,
              snapLock: snapped.nextLock,
              hudLabel: undefined,
              ...(session.autoLayoutReorder
                ? { autoLayoutReorder: { ...session.autoLayoutReorder, slot: null } }
                : {}),
            },
            previewNodes,
            previewCreateNodes: null,
            guides: snapped.guides,
            preventDefault: true,
          };
        }
      }

      if (!cloneMode && session.flowLayoutDragLocked) {
        // A flow child outside a valid reorder slot must never fall through to the
        // freeform x/y mover. Clear any stale drag preview when the pointer leaves the slot area.
        return {
          session: {
            ...session,
            previewNodes: undefined,
            snapLock: null,
            ...(session.autoLayoutReorder
              ? { autoLayoutReorder: { ...session.autoLayoutReorder, slot: null } }
              : {}),
          },
          previewNodes: null,
          previewCreateNodes: null,
          guides: [],
          preventDefault: true,
        };
      }

      const moveBaseNodes =
        !cloneMode &&
        session.autoLayoutReorder &&
        session.autoLayoutReorder.containerScopeNodes &&
        session.autoLayoutReorder.containerScopeNodes.length > 0
          ? session.autoLayoutReorder.containerScopeNodes
          : session.nodes;
      const moveBaseIds =
        moveBaseNodes === session.nodes ? session.ids : moveBaseNodes.map((n) => n.id);

      const snapped = solveTranslationSnap({
        movingNodes: moveBaseNodes,
        dx,
        dy,
        artboard,
        profile: snapProfile,
        canvasUnitsPerPixel: unitsPerPx,
        bypass: bypassSnap,
        lockAxis,
        spatialIndex: context.spatialIndex,
        nodeById: context.staticNodeById,
        layerStates: context.layerStates,
        otherNodes: context.otherNodes,
        allNodes: context.canvasNodes,
        childrenByParent: context.childrenByParent,
        excludeIds: cloneMode ? undefined : moveBaseIds,
        includeSelfAsTargets: cloneMode,
        previousLock: bypassSnap ? null : session.snapLock,
      });

      if (cloneMode) {
        const cloneIdMap = getOrCreateCloneIdMap(session.nodes, session.cloneIdMap);
        const cloneNodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
        const clonedPreview = cloneNodesForDuplicate(
          session.nodes,
          snapped.dx,
          snapped.dy,
          cloneIdMap,
          cloneNodeById,
        );
        return {
          session: {
            ...session,
            cloneMode: true,
            cloneIdMap,
            previewNodes: clonedPreview,
            snapLock: snapped.nextLock,
            hudLabel: `Clone · ΔX ${Math.round(snapped.dx)} · ΔY ${Math.round(snapped.dy)}`,
            ...(session.autoLayoutReorder
              ? { autoLayoutReorder: { ...session.autoLayoutReorder, slot: null } }
              : {}),
          },
          previewNodes: null,
          previewCreateNodes: clonedPreview,
          guides: snapped.guides,
          preventDefault: true,
        };
      }

      const moveNodeById =
        context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
      const moveBaseIdSet = new Set(moveBaseIds);
      const previewNodes = moveBaseNodes.map((node) => {
        // When dragging a child inside a scaled parent without moving that parent, convert
        // world delta into parent-local space so pointer movement tracks 1:1 with zero drift.
        const parentMoved = Boolean(node.parentId && moveBaseIdSet.has(node.parentId));
        if (!parentMoved && node.parentId) {
          const ancMatrix = computeAncestorChainMatrix(node, moveNodeById);
          if (!isIdentityMatrix(ancMatrix)) {
            const localDelta = worldDeltaToParentLocal(ancMatrix, { x: snapped.dx, y: snapped.dy });
            if (localDelta) {
              return {
                ...node,
                x: Math.round((node.x + localDelta.x) * 100) / 100,
                y: Math.round((node.y + localDelta.y) * 100) / 100,
              };
            }
          }
        }
        return {
          ...node,
          x: Math.round((node.x + snapped.dx) * 100) / 100,
          y: Math.round((node.y + snapped.dy) * 100) / 100,
        };
      });
      return {
        session: {
          ...session,
          cloneMode: false,
          previewNodes,
          snapLock: snapped.nextLock,
          hudLabel: undefined,
          ...(session.autoLayoutReorder
            ? { autoLayoutReorder: { ...session.autoLayoutReorder, slot: null } }
            : {}),
        },
        previewNodes,
        previewCreateNodes: null,
        guides: snapped.guides,
        preventDefault: true,
      };
      })();
      if (
        transition.session &&
        (transition.session.kind === 'smart-handle' ||
          transition.session.kind === 'anchor-edit' ||
          transition.session.kind === 'select-transform')
      ) {
        return {
          ...transition,
          session: {
            ...transition.session,
            lastPoint: event.point,
            lastModifiers: captureModifiers(event),
          },
        };
      }
      return transition;
    },

    onPointerUp(event, context): CanvasToolTransition {
      const rawSession = context.session;
      if (!rawSession || rawSession.pointerId !== event.pointerId) return {};
      if (rawSession.kind === 'smart-handle') {
        if (rawSession.handle.kind === 'pivot') {
          return {
            session: null,
            notice: 'Updated custom rotation pivot (double-click pivot to reset).',
            preventDefault: true,
          };
        }
        const clickDragThreshold = Math.max(0.5, Math.min(4, 1.5 * getCanvasUnitsPerPixel(context)));
        const movedSinceLastMove =
          !rawSession.lastPoint ||
          Math.hypot(event.point.x - rawSession.lastPoint.x, event.point.y - rawSession.lastPoint.y) > 1e-9;
        const shouldEvaluateFinalUp =
          movedSinceLastMove &&
          (Boolean(rawSession.previewNode) ||
            Math.hypot(event.point.x - rawSession.start.x, event.point.y - rawSession.start.y) >=
              clickDragThreshold);
        const moveRes = shouldEvaluateFinalUp
          ? this.onPointerMove(withSessionModifiers(event, rawSession.lastModifiers), context)
          : {};
        const session = moveRes.session?.kind === 'smart-handle' ? moveRes.session : rawSession;
        if (
          (session.handle.kind === 'autolayout-padding' || session.handle.kind === 'autolayout-gap') &&
          session.node &&
          session.previewNode
        ) {
          const changed = classifyNodeChange(session.node, session.previewNode).hasAnyChange;
          return {
            ...(changed ? { commitNodes: [session.previewNode] } : {}),
            session: null,
            previewNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        const changed = session.node && session.previewNode && nodesGeometryChanged([session.node], [session.previewNode]);
        return {
          ...(changed && session.previewNode ? { commitNodes: [session.previewNode] } : {}),
          session: null,
          previewNodes: null,
          guides: [],
          preventDefault: true,
        };
      }
      if (rawSession.kind === 'anchor-edit') {
        if (rawSession.toggleAnchorOnClick) {
          const screenDistance = getAnchorScreenDistance(
            rawSession.start,
            rawSession.startClientX,
            rawSession.startClientY,
            event,
            rawSession.zoomAtStart ?? context.zoom ?? 1,
          );
          if (screenDistance < 4 && rawSession.anchorRef) {
            const nextAnchors = (rawSession.selectedAnchors ?? context.selectedAnchors ?? [])
              .filter((ref) => !isSameAnchorRef(ref, rawSession.anchorRef!));
            return {
              selection: resolveAnchorSelectionNodes(nextAnchors, rawSession.node.id, context.canvasNodes),
              selectedAnchors: nextAnchors,
              activeAnchor: deriveActiveAnchorFromSelection(nextAnchors, context.canvasNodes),
              session: null,
              previewNodes: null,
              guides: [],
              preventDefault: true,
            };
          }
        }
        const clickDragThreshold = Math.max(0.5, Math.min(4, 1.5 * getCanvasUnitsPerPixel(context)));
        const movedSinceLastMove =
          !rawSession.lastPoint ||
          Math.hypot(event.point.x - rawSession.lastPoint.x, event.point.y - rawSession.lastPoint.y) > 1e-9;
        const shouldEvaluateFinalUp =
          movedSinceLastMove &&
          (Boolean(rawSession.previewNode) ||
            Boolean(rawSession.previewNodes && rawSession.previewNodes.length > 0) ||
            Boolean(rawSession.altPendingToggle) ||
            Math.hypot(event.point.x - rawSession.start.x, event.point.y - rawSession.start.y) >=
              clickDragThreshold);
        const moveRes = shouldEvaluateFinalUp
          ? this.onPointerMove(withSessionModifiers(event, rawSession.lastModifiers), context)
          : {};
        const session = moveRes.session?.kind === 'anchor-edit' ? moveRes.session : rawSession;
        if (session.altPendingToggle && !session.passedDeadzone) {
          const ref = session.anchorRef;
          const toggled =
            (ref ? toggleAnchorPointTypeByRef(session.node, ref) : null) ??
            (!ref || ref.contourId === MAIN_CONTOUR_ID
              ? toggleAnchorPointType(session.node, session.pointIndex)
              : null);
          return {
            ...(toggled ? { commitNodes: [{ ...toggled, shapeMeta: undefined }] } : {}),
            session: null,
            previewNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        if (session.previewNodes && session.multiNodes && session.previewNodes.length > 0) {
          const changedNodes: PathNode[] = [];
          for (let i = 0; i < session.previewNodes.length; i += 1) {
            const orig = session.multiNodes[i];
            const next = session.previewNodes[i];
            if (orig && next && nodesGeometryChanged([orig], [next])) {
              changedNodes.push(next);
            }
          }
          if (changedNodes.length > 0) {
            return {
              commitNodes: changedNodes,
              session: null,
              previewNodes: null,
              guides: [],
              preventDefault: true,
            };
          }
        }
        const changed = session.previewNode && nodesGeometryChanged([session.node], [session.previewNode]);
        if (!changed && session.collapseToSingleOnClick && session.anchorRef) {
          const singleRef = session.anchorRef;
          return {
            selection: [session.node.id],
            selectedAnchors: [singleRef],
            activeAnchor: {
              nodeId: session.node.id,
              contourId: singleRef.contourId,
              pointId: singleRef.pointId,
              pointIndex: session.pointIndex,
            },
            session: null,
            previewNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        return {
          ...(changed && session.previewNode ? { commitNodes: [session.previewNode] } : {}),
          session: null,
          previewNodes: null,
          guides: [],
          preventDefault: true,
        };
      }
      if (rawSession.kind === 'marquee-selection') {
        const session = rawSession;
        const box = rectangleBounds(session.start, event.point);
        const unitsPerPx = getCanvasUnitsPerPixel(context);
        const clickThreshold = Math.max(0.5, Math.min(4, 1.5 * unitsPerPx));
        const dragged = box.width > clickThreshold || box.height > clickThreshold;
        if (!dragged) {
          const selection = session.additive || session.subtractive ? session.initialIds : [];
          return {
            selection,
            ...(!session.additive && !session.subtractive ? { selectedAnchors: [], activeAnchor: null } : {}),
            session: null,
            previewNodes: null,
            previewCreateNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        const nodeById = context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
        const rect = {
          minX: box.x,
          minY: box.y,
          maxX: box.x + box.width,
          maxY: box.y + box.height,
        };
        // Query the broad phase once and reuse it for Anchor and ordinary object marquee paths.
        const spatialIds = context.spatialIndex
          ? new Set(context.spatialIndex.queryRect(rect))
          : null;
        if (exactLayer) {
          const editablePathMap = new Map<string, PathNode>();
          for (const node of context.selectableNodes) {
            if (spatialIds && !spatialIds.has(node.id)) continue;
            if (
              node.type === 'path' &&
              node.visible !== false &&
              !isNodeEffectivelyLocked(node, nodeById, context.layerStates)
            ) {
              editablePathMap.set(node.id, node);
            }
          }
          for (const node of context.selectedNodes) {
            if (
              node.type === 'path' &&
              node.visible !== false &&
              !isNodeEffectivelyLocked(node, nodeById, context.layerStates)
            ) {
              editablePathMap.set(node.id, node);
            }
          }
          if (context.selectedAnchors) {
            for (const ref of context.selectedAnchors) {
              if (editablePathMap.has(ref.nodeId)) continue;
              const owner = nodeById.get(ref.nodeId);
              if (
                owner &&
                owner.type === 'path' &&
                owner.visible !== false &&
                !isNodeEffectivelyLocked(owner, nodeById, context.layerStates)
              ) {
                editablePathMap.set(owner.id, owner);
              }
            }
          }
          const selectedEditablePaths = Array.from(editablePathMap.values());
          if (selectedEditablePaths.length > 0) {
            // A box that merely overlaps a Path but contains no Anchor remains an
            // ordinary object marquee; it must not silently consume the gesture.
            const rawHits = selectAnchorsInWorldRect(rect, selectedEditablePaths, nodeById);
            if (rawHits.length > 0) {
              const nextAnchors = selectAnchorsInWorldRect(rect, selectedEditablePaths, nodeById, {
                existing: context.selectedAnchors,
                additive: session.additive,
                subtractive: session.subtractive,
              });
              return {
                selection: nextAnchors.length > 0
                  ? resolveAnchorSelectionNodes(nextAnchors, selectedEditablePaths[0].id, context.canvasNodes)
                  : [],
                selectedAnchors: nextAnchors,
                activeAnchor: deriveActiveAnchorFromSelection(nextAnchors, context.canvasNodes),
                session: null,
                previewNodes: null,
                previewCreateNodes: null,
                guides: [],
                preventDefault: true,
              };
            }
          }
        }
        const ids = context.selectableNodes
          .filter((node) => {
            if (spatialIds && !spatialIds.has(node.id)) return false;
            return doesMarqueeIntersectClippedNode(box, node, nodeById);
          })
          .map((node) => node.id);
        let resolved: string[];
        if (exactLayer) {
          resolved = ids;
        } else {
          const resolvedSet = new Set<string>();
          for (const id of ids) {
            for (const targetId of getCanvasClickSelectionIds(context.canvasNodes, id)) {
              resolvedSet.add(targetId);
            }
          }
          resolved = context.canvasNodes.filter((node) => resolvedSet.has(node.id)).map((node) => node.id);
        }
        let selection: string[];
        if (session.subtractive) {
          const removed = new Set(resolved);
          selection = session.initialIds.filter((id) => !removed.has(id));
        } else if (session.additive) {
          selection = [...new Set([...session.initialIds, ...resolved])];
        } else {
          selection = resolved;
        }
        return {
          selection,
          ...(!session.additive && !session.subtractive ? { selectedAnchors: [], activeAnchor: null } : {}),
          session: null,
          previewNodes: null,
          previewCreateNodes: null,
          guides: [],
          preventDefault: true,
        };
      }
      if (rawSession.kind === 'select-transform') {
        const unitsPerPx = getCanvasUnitsPerPixel(context);
        const clickDragThreshold = Math.max(0.5, Math.min(4, 1.5 * unitsPerPx));
        const pointerDistFromStart = Math.hypot(
          event.point.x - rawSession.start.x,
          event.point.y - rawSession.start.y,
        );
        const movedSinceLastMove =
          !rawSession.lastPoint ||
          Math.hypot(event.point.x - rawSession.lastPoint.x, event.point.y - rawSession.lastPoint.y) > 1e-9;
        const shouldEvaluateFinalUp =
          movedSinceLastMove &&
          (Boolean(rawSession.previewNodes) ||
            rawSession.mode !== 'move' ||
            pointerDistFromStart >= clickDragThreshold);
        const moveRes = shouldEvaluateFinalUp
          ? this.onPointerMove(withSessionModifiers(event, rawSession.lastModifiers), context)
          : {};
        const session = moveRes.session?.kind === 'select-transform' ? moveRes.session : rawSession;
        if (session.cloneMode && session.previewNodes && session.previewNodes.length > 0) {
          const moved = session.nodes.some((orig, idx) => {
            const clone = session.previewNodes?.[idx];
            return clone && (Math.abs(orig.x - clone.x) > 0.01 || Math.abs(orig.y - clone.y) > 0.01 || Math.abs((orig.rotation || 0) - (clone.rotation || 0)) > 0.01);
          });
          if (!moved) {
            return { session: null, previewNodes: null, previewCreateNodes: null, guides: [], preventDefault: true };
          }
          const clonedIdSet = new Set(session.previewNodes.map((n) => n.id));
          const clonedSelectionIds = session.selectionIds && session.cloneIdMap
            ? session.selectionIds
                .map((id) => session.cloneIdMap?.[id])
                .filter((id): id is string => Boolean(id && clonedIdSet.has(id)))
            : session.previewNodes
                .filter((n) => !n.parentId || !clonedIdSet.has(n.parentId))
                .map((n) => n.id);
          return {
            createNodes: session.previewNodes,
            selection: clonedSelectionIds.length > 0 ? clonedSelectionIds : session.previewNodes.map((n) => n.id),
            session: null,
            previewNodes: null,
            previewCreateNodes: null,
            guides: [],
            notice: `Duplicated ${session.previewNodes.length} layer${session.previewNodes.length === 1 ? '' : 's'} with Alt+Drag.`,
            preventDefault: true,
          };
        }
        if (session.autoLayoutReorder?.slot) {
          const slot = session.autoLayoutReorder.slot;
          return {
            ...(slot.move
              ? {
                  moveLayer: {
                    nodeId: slot.draggedId,
                    targetId: slot.move.targetId,
                    position: slot.move.position,
                  },
                  notice: `Reordered layer to slot #${slot.displaySlotNumber}.`,
                }
              : {}),
            session: null,
            previewNodes: null,
            previewCreateNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        if (session.visualOffsetDrag) {
          const startById = new Map(session.nodes.map((n) => [n.id, n]));
          const startRoots = session.previewNodes
            ? session.previewNodes
                .map((p) => startById.get(p.id))
                .filter((n): n is DesignNode => Boolean(n))
            : [];
          const changed = Boolean(
            startRoots.length > 0 &&
            session.previewNodes &&
            startRoots.length === session.previewNodes.length &&
            nodesGeometryChanged(startRoots, session.previewNodes),
          );
          return {
            ...(changed && session.previewNodes ? { commitNodes: session.previewNodes } : {}),
            session: null,
            previewNodes: null,
            previewCreateNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        if (session.flowLayoutDragLocked) {
          return {
            session: null,
            previewNodes: null,
            previewCreateNodes: null,
            guides: [],
            preventDefault: true,
          };
        }
        const commitBaseNodes =
          session.autoLayoutReorder &&
          !session.autoLayoutReorder.slot &&
          session.autoLayoutReorder.containerScopeNodes &&
          session.autoLayoutReorder.containerScopeNodes.length > 0
            ? session.autoLayoutReorder.containerScopeNodes
            : session.nodes;
        const changed = session.previewNodes && nodesGeometryChanged(commitBaseNodes, session.previewNodes);
        return {
          ...(changed && session.previewNodes ? { commitNodes: session.previewNodes } : {}),
          ...(changed && session.autoLayoutReorder && !session.autoLayoutReorder.slot
            ? { selection: [session.autoLayoutReorder.containerId] }
            : {}),
          session: null,
          previewNodes: null,
          previewCreateNodes: null,
          guides: [],
          preventDefault: true,
        };
      }
      return {};
    },

    onPointerCancel(_event, context) {
      if (!context.session) return {};
      const restorePivot =
        context.session.kind === 'smart-handle' && context.session.handle.kind === 'pivot'
          ? { customPivot: context.session.initialPivot ?? null }
          : {};
      return { session: null, previewNodes: null, previewCreateNodes: null, guides: [], ...restorePivot };
    },

    onKeyDown(event, context): CanvasToolTransition {
      if (event.key === 'Escape' && context.session) {
        const restorePivot =
          context.session.kind === 'smart-handle' && context.session.handle.kind === 'pivot'
            ? { customPivot: context.session.initialPivot ?? null }
            : {};
        return { session: null, previewNodes: null, previewCreateNodes: null, guides: [], ...restorePivot, preventDefault: true };
      }
      // Direct Selection (A): Delete / Backspace deletes selected anchor point(s) cleanly!
      if (
        exactLayer &&
        !context.session &&
        (event.key === 'Backspace' || event.key === 'Delete') &&
        context.selectedAnchors &&
        context.selectedAnchors.length > 1
      ) {
        const nodeById =
          context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]));
        const layerStates = context.layerStates;
        const selectablePathById = new Map<string, PathNode>();
        for (const node of context.selectableNodes) {
          if (node.type === 'path' && !isNodeEffectivelyLocked(node, nodeById, layerStates)) {
            selectablePathById.set(node.id, node);
          }
        }
        const anchorsByNodeId = new Map<string, AnchorRef[]>();
        for (const ref of context.selectedAnchors) {
          let list = anchorsByNodeId.get(ref.nodeId);
          if (!list) {
            list = [];
            anchorsByNodeId.set(ref.nodeId, list);
          }
          list.push(ref);
        }
        const committedNodes: PathNode[] = [];
        const remainingAnchors: AnchorRef[] = [];
        let deletedCount = 0;
        for (const [nodeId, refs] of anchorsByNodeId) {
          const orig = selectablePathById.get(nodeId);
          if (!orig) {
            remainingAnchors.push(...refs);
            continue;
          }
          let current: PathNode = orig;
          let nodeMutated = false;
          for (const ref of refs) {
            const next = deleteAnchorByRef(current, {
              contourId: ref.contourId,
              pointId: ref.pointId,
            });
            if (next) {
              current = next;
              nodeMutated = true;
              deletedCount += 1;
            } else {
              remainingAnchors.push(ref);
            }
          }
          if (nodeMutated) {
            committedNodes.push(current);
          }
        }
        if (committedNodes.length > 0) {
          const updatedNodesById = new Map(context.canvasNodes.map((n) => [n.id, n]));
          for (const c of committedNodes) updatedNodesById.set(c.id, c);
          const nextNodes = Array.from(updatedNodesById.values());
          return {
            commitNodes: committedNodes,
            selectedAnchors: remainingAnchors,
            activeAnchor: deriveActiveAnchorFromSelection(remainingAnchors, nextNodes),
            notice: `Deleted ${deletedCount} anchor point${deletedCount === 1 ? '' : 's'}.`,
            preventDefault: true,
          };
        }
        return { notice: 'Cannot delete anchor: minimum contour points reached.', preventDefault: true };
      }

      const effectiveActiveAnchor =
        deriveActiveAnchorFromSelection(context.selectedAnchors, context.selectableNodes) ??
        context.activeAnchor ??
        null;
      if (exactLayer && !context.session && (event.key === 'Backspace' || event.key === 'Delete') && effectiveActiveAnchor) {
        const target = context.selectableNodes.find(
          (node): node is PathNode => node.id === effectiveActiveAnchor.nodeId && node.type === 'path',
        );
        if (target) {
          const updated =
            effectiveActiveAnchor.contourId && effectiveActiveAnchor.pointId
              ? deleteAnchorByRef(target, {
                  contourId: effectiveActiveAnchor.contourId,
                  pointId: effectiveActiveAnchor.pointId,
                })
              : deleteAnchorPoint(target, effectiveActiveAnchor.pointIndex);
          if (updated) {
            return {
              commitNodes: [updated],
              selectedAnchors: [],
              activeAnchor: null,
              notice: 'Deleted anchor point.',
              preventDefault: true,
            };
          }
          return { notice: 'Cannot delete anchor: minimum contour points reached.', preventDefault: true };
        }
      }
      // Parametric Star/Polygon live spikes/sides tuning via Alt+ArrowUp / Alt+ArrowDown when selected
      if (!context.session && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && context.selectedNodes.length === 1) {
        const single = context.selectedNodes[0];
        if (single.type === 'path' && single.shapeMeta) {
          const step = event.key === 'ArrowUp' ? 1 : -1;
          if (single.shapeMeta.kind === 'polygon') {
            const nextSides = Math.max(3, Math.min(24, single.shapeMeta.sides + step));
            const updated = updateParametricPathNode(single, { kind: 'polygon', sides: nextSides });
            return { commitNodes: [updated], notice: `Polygon sides: ${nextSides}`, preventDefault: true };
          }
          if (single.shapeMeta.kind === 'star') {
            const nextSpikes = Math.max(3, Math.min(24, single.shapeMeta.spikes + step));
            const updated = updateParametricPathNode(single, {
              kind: 'star',
              spikes: nextSpikes,
              innerRatio: single.shapeMeta.innerRatio,
            });
            return { commitNodes: [updated], notice: `Star points: ${nextSpikes}`, preventDefault: true };
          }
        }
      }
      // Precision Arrow-Key Nudge (1px, or 10px with Shift) for selected layers or active Bezier anchor!
      if (
        !context.session &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        const step = event.shiftKey ? 10 : 1;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;

        if (exactLayer && effectiveActiveAnchor) {
          const targetPath = context.selectableNodes.find(
            (node): node is PathNode => node.id === effectiveActiveAnchor.nodeId && node.type === 'path',
          );
          if (targetPath) {
            const inverseWorldMatrix = getNodeWorldToGeometryLocalMatrix(targetPath, context);
            if (!inverseWorldMatrix) return { preventDefault: true };
            const localDelta = applyMatrixToVector(inverseWorldMatrix, { x: dx, y: dy });
            const targetContourId = effectiveActiveAnchor.contourId ?? MAIN_CONTOUR_ID;
            const targetPointId = effectiveActiveAnchor.pointId;
            const updated = mapPathContour(targetPath, targetContourId, (contour) =>
              contour.points.map((pt, index) => {
                const isTarget = targetPointId ? pt.id === targetPointId : index === effectiveActiveAnchor.pointIndex;
                if (!isTarget) return pt;
                return {
                  ...pt,
                  x: Math.round((pt.x + localDelta.x) * 100) / 100,
                  y: Math.round((pt.y + localDelta.y) * 100) / 100,
                  ...(pt.handleIn ? { handleIn: { x: Math.round((pt.handleIn.x + localDelta.x) * 100) / 100, y: Math.round((pt.handleIn.y + localDelta.y) * 100) / 100 } } : {}),
                  ...(pt.handleOut ? { handleOut: { x: Math.round((pt.handleOut.x + localDelta.x) * 100) / 100, y: Math.round((pt.handleOut.y + localDelta.y) * 100) / 100 } } : {}),
                };
              }),
            );
            if (updated) {
              const normalized = normalizePathNode({ ...updated, shapeMeta: undefined });
              const anchorRefs: AnchorRef[] =
                context.selectedAnchors && context.selectedAnchors.length > 0
                  ? [...context.selectedAnchors]
                  : [
                      {
                        nodeId: targetPath.id,
                        contourId: targetContourId,
                        pointId: targetPointId ?? targetPath.points[effectiveActiveAnchor.pointIndex]?.id ?? String(effectiveActiveAnchor.pointIndex),
                      },
                    ];
              const coalesceKey = serializeOpCoalesceKey({
                documentId: context.document.id,
                kind: 'anchor-nudge',
                anchorRefs,
                axisOrModifier: `${event.key}:${event.shiftKey ? 'shift' : 'base'}`,
              });
              return {
                commitNodes: [normalized],
                coalesceKey,
                ...(context.selectedAnchors ? { selectedAnchors: context.selectedAnchors } : {}),
                activeAnchor: effectiveActiveAnchor,
                preventDefault: true,
              };
            }
          }
        }

        if (context.selectedNodes.length > 0) {
          const nodeById = context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
          // Single flow child inside an Auto-Layout container reorders along the layout axis on Arrow keys!
          if (!event.shiftKey) {
            const selectedSet = new Set(context.selectedNodes.map((n) => n.id));
            const selectedRoots = context.selectedNodes.filter(
              (n) => (!n.parentId || !selectedSet.has(n.parentId)) && !isNodeEffectivelyLocked(n, nodeById, context.layerStates),
            );
            if (selectedRoots.length === 1 && selectedRoots[0].parentId) {
              const singleChild = selectedRoots[0];
              const parentContainer = context.canvasNodes.find((n) => n.id === singleChild.parentId);
              if (isAutoLayoutContainer(parentContainer)) {
                const reorder = resolveAutoLayoutKeyboardReorder(
                  parentContainer,
                  singleChild,
                  event.key,
                  context.canvasNodes,
                );
                if (reorder) {
                  return {
                    moveLayer: {
                      nodeId: singleChild.id,
                      targetId: reorder.targetId,
                      position: reorder.position,
                    },
                    notice: `Reordered layer to slot #${reorder.displaySlotNumber}.`,
                    preventDefault: true,
                  };
                }
                // Consume arrow key cleanly on flow children so auto-layout doesn't create dead coordinate nudges
                const pos = singleChild.layoutChild?.position;
                if (pos !== 'absolute' && pos !== 'fixed' && pos !== 'sticky') {
                  return { preventDefault: true };
                }
              }
            }
          }

          const nudgeTargets = resolveTransformScopeNodes(
            context.selectedNodeIds,
            context.canvasNodes,
            context.selectableNodes,
            exactLayer,
            context.layerStates,
          );
          const unlockedSelected = context.selectedNodes.filter(
            (node) => !isNodeEffectivelyLocked(node, nodeById, context.layerStates),
          );
          const targets = nudgeTargets.length > 0 ? nudgeTargets : unlockedSelected;
          if (targets.length === 0) {
            return { preventDefault: true };
          }
          const targetIds = new Set(targets.map((node) => node.id));
          const targetRoots = targets.filter((node) => !node.parentId || !targetIds.has(node.parentId));

          // Shift+Arrow is a visual nudge for flow children. Preserve their owned layout
          // slots exactly as pointer dragging does, instead of writing coordinates that
          // the next Auto Layout pass would overwrite.
          const flowRoots = event.shiftKey
            ? resolveFlowChildVisualDragRoots(targetRoots, nodeById)
            : [];
          if (flowRoots.length > 0) {
            return {
              commitNodes: flowRoots.map((root) => applyWorldDeltaToVisualOffset(root, nodeById, dx, dy)),
              coalesceKey: serializeOpCoalesceKey({
                documentId: context.document.id,
                kind: 'node-nudge',
                nodeIds: flowRoots.map((root) => root.id),
                axisOrModifier: `${event.key}:${event.shiftKey ? 'shift' : 'base'}`,
              }),
              preventDefault: true,
            };
          }

          const nudged = targets.map((node) => {
            // Match pointer movement: when the parent is not part of this transform scope,
            // convert the one-pixel world delta through the full inverse ancestor matrix.
            const parentMoved = Boolean(node.parentId && targetIds.has(node.parentId));
            if (!parentMoved && node.parentId) {
              const ancestorMatrix = computeAncestorChainMatrix(node, nodeById);
              if (!isIdentityMatrix(ancestorMatrix)) {
                const localDelta = worldDeltaToParentLocal(ancestorMatrix, { x: dx, y: dy });
                if (localDelta) {
                  return {
                    ...node,
                    x: Math.round((node.x + localDelta.x) * 100) / 100,
                    y: Math.round((node.y + localDelta.y) * 100) / 100,
                  };
                }
              }
            }
            return {
              ...node,
              x: Math.round((node.x + dx) * 100) / 100,
              y: Math.round((node.y + dy) * 100) / 100,
            };
          });
          const coalesceKey = serializeOpCoalesceKey({
            documentId: context.document.id,
            kind: 'node-nudge',
            nodeIds: nudged.map((n) => n.id),
            axisOrModifier: `${event.key}:${event.shiftKey ? 'shift' : 'base'}`,
          });
          return {
            commitNodes: nudged,
            coalesceKey,
            preventDefault: true,
          };
        }
      }
      return {};
    },

    renderOverlay(context) {
      const session = context.session;
      if (session?.kind === 'marquee-selection') {
        return { kind: 'marquee', bounds: rectangleBounds(session.start, session.current) };
      }
      if (session?.kind === 'smart-handle' && session.hudLabel && session.hudPoint) {
        const variant =
          session.handle.kind === 'pivot'
            ? 'rotate'
            : session.handle.kind === 'autolayout-padding' || session.handle.kind === 'autolayout-gap'
              ? 'spacing'
              : 'default';
        return {
          kind: 'smart-hud',
          x: session.hudPoint.x,
          y: session.hudPoint.y,
          text: session.hudLabel,
          variant,
        };
      }
      if (session?.kind === 'select-transform' && session.mode === 'rotate') {
        const center = session.pivot ?? {
          x: session.bounds.x + session.bounds.width / 2,
          y: session.bounds.y + session.bounds.height / 2,
        };
        const radius = Math.max(32, Math.hypot(session.bounds.width, session.bounds.height) / 2);
        return { kind: 'rotate-ring', center, radius, angleDeg: session.currentAngle ?? 0 };
      }
      if (session?.kind === 'select-transform' && session.autoLayoutReorder?.slot) {
        return {
          kind: 'autolayout-reorder',
          containerBounds: session.autoLayoutReorder.containerBounds,
          containerCorners: session.autoLayoutReorder.containerCorners,
          slot: session.autoLayoutReorder.slot,
        };
      }
      if (session?.kind === 'select-transform' && session.hudLabel && session.previewNodes?.length) {
        const overlayMap = new Map(
          (context.staticNodeById ?? new Map(context.canvasNodes.map((n) => [n.id, n]))),
        );
        for (const p of session.previewNodes) overlayMap.set(p.id, p);
        const b = getVisualSelectionBounds(session.previewNodes, overlayMap) ?? getBounds(session.previewNodes);
        if (b) {
          return {
            kind: 'smart-hud',
            x: b.x + b.width / 2,
            y: b.y + b.height + 18 * getCanvasUnitsPerPixel(context),
            text: session.hudLabel,
            variant: 'default',
          };
        }
      }
      return null;
    },

    cursorStyle(context) {
      if (context.session?.kind === 'anchor-edit') return 'crosshair';
      if (context.session?.kind === 'smart-handle') {
        if (context.session.handle.kind === 'autolayout-padding') {
          return context.session.handle.edge === 'top' || context.session.handle.edge === 'bottom'
            ? 'ns-resize'
            : 'ew-resize';
        }
        if (context.session.handle.kind === 'autolayout-gap') {
          return context.session.handle.axis === 'horizontal' ? 'ew-resize' : 'ns-resize';
        }
        return 'grabbing';
      }
      if (context.session?.kind === 'select-transform') {
        if (context.session.mode === 'rotate') return 'grabbing';
        if (context.session.cloneMode) return 'copy';
        if (context.session.autoLayoutReorder?.slot) return 'grabbing';
        if (context.session.mode === 'move') return 'move';
        const h = context.session.handle;
        if (h === 'n' || h === 's') return 'ns-resize';
        if (h === 'e' || h === 'w') return 'ew-resize';
        if (h === 'ne' || h === 'sw') return 'nesw-resize';
        return 'nwse-resize';
      }
      return 'default';
    },
  };
}

export const selectTool = createSelectTool('select', false, false);
export const directSelectionTool = createSelectTool('direct-selection', true, false);
export const scaleTool = createSelectTool('scale', false, true);
