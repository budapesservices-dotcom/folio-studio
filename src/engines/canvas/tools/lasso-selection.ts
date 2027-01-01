import { getCanvasClickSelectionIds } from '../../../core/document/layers';
import type { PathNode } from '../../../core/document/types';
import {
  compileLassoRegion,
  createBoundedWindowLassoDecimator,
  createLassoBuffer,
  createLassoClipCache,
  doesLassoIntersectVisibleNode,
  extractLassoPoints,
  extractLassoPreviewPoints,
  formatLassoPreviewSvgPoints,
  queryLassoCandidateNodes,
  selectAnchorsInLasso,
} from '../lasso';
import { getCanvasUnitsPerPixel } from './geometry';
import { deriveActiveAnchorFromSelection, isNodeEffectivelyLocked } from './select';
import type { CanvasToolContext, CanvasToolHandler, LassoSelectionSession } from './types';

function filterExistingIds(
  ids: readonly string[],
  nodes: CanvasToolContext['canvasNodes'],
): string[] {
  if (ids.length === 0) return [];
  const existing = new Set(nodes.map((node) => node.id));
  return ids.filter((id) => existing.has(id));
}

function mergeSelection(
  session: LassoSelectionSession,
  hits: string[],
  nodes: CanvasToolContext['canvasNodes'],
): string[] {
  const hitSet = new Set<string>();
  for (const id of hits) {
    getCanvasClickSelectionIds(nodes, id).forEach((selectedId) => hitSet.add(selectedId));
  }
  const resolved = nodes.filter((node) => hitSet.has(node.id)).map((node) => node.id);
  const initialIds = filterExistingIds(session.initialIds, nodes);
  if (session.subtractive) {
    const removed = new Set(resolved);
    return initialIds.filter((id) => !removed.has(id));
  }
  return session.additive ? [...new Set([...initialIds, ...resolved])] : resolved;
}

export const lassoSelectionTool: CanvasToolHandler = {
  id: 'lasso-selection',
  label: 'Lasso Selection',
  description: 'Draw a freehand loop to select every visible object touched or enclosed by the path.',
  group: 'selection',
  icon: 'lasso',
  onPointerDown(event, context) {
    if (event.button !== 0) return {};
    const buffer = createLassoBuffer();
    const decimator = createBoundedWindowLassoDecimator(
      buffer,
      event.point.x,
      event.point.y,
      getCanvasUnitsPerPixel(context),
    );
    return {
      session: {
        kind: 'lasso-selection',
        pointerId: event.pointerId,
        points: [event.point],
        buffer,
        decimator,
        additive: event.shiftKey,
        subtractive: event.ctrlKey || event.metaKey,
        initialIds: context.selectedNodeIds,
      },
      capturePointer: true,
      preventDefault: true,
    };
  },
  onPointerMove(event, context) {
    const session = context.session;
    if (!session || session.kind !== 'lasso-selection' || session.pointerId !== event.pointerId) return {};
    const additive = event.shiftKey;
    const subtractive = event.ctrlKey || event.metaKey;
    const modifiersChanged = additive !== session.additive || subtractive !== session.subtractive;

    if (session.decimator && session.buffer) {
      const status = session.decimator.push(event.point.x, event.point.y);
      if (status === 'rejected' && !modifiersChanged) {
        return { session, preventDefault: true };
      }
      return {
        session: {
          ...session,
          additive,
          subtractive,
        },
        preventDefault: true,
      };
    }

    // Fallback for synthetic test sessions constructed without a decimator
    const last = session.points[session.points.length - 1];
    const minSample = Math.max(0.4, 1.5 * getCanvasUnitsPerPixel(context));
    if (Math.hypot(event.point.x - last.x, event.point.y - last.y) < minSample) {
      return modifiersChanged
        ? { session: { ...session, additive, subtractive }, preventDefault: true }
        : {};
    }
    return {
      session: { ...session, additive, subtractive, points: [...session.points, event.point] },
      preventDefault: true,
    };
  },
  onPointerUp(event, context) {
    const session = context.session;
    if (!session || session.kind !== 'lasso-selection' || session.pointerId !== event.pointerId) return {};
    const finalSession: LassoSelectionSession = {
      ...session,
      additive: event.shiftKey,
      subtractive: event.ctrlKey || event.metaKey,
    };
    let compiledLasso = null;
    if (finalSession.decimator && finalSession.buffer) {
      finalSession.decimator.finish(event.point.x, event.point.y);
      compiledLasso = compileLassoRegion(finalSession.buffer, 'evenodd');
    } else {
      compiledLasso = compileLassoRegion([...finalSession.points, event.point], 'evenodd');
    }
    if (!compiledLasso) {
      const hasModifier = finalSession.additive || finalSession.subtractive;
      return {
        selection: hasModifier ? filterExistingIds(finalSession.initialIds, context.canvasNodes) : [],
        ...(!hasModifier ? { selectedAnchors: [], activeAnchor: null } : {}),
        session: null,
        guides: [],
        preventDefault: true,
      };
    }
    const nodeById = context.staticNodeById ?? new Map(context.canvasNodes.map((node) => [node.id, node]));
    const candidates = queryLassoCandidateNodes(
      compiledLasso.bbox,
      context.selectableNodes,
      nodeById,
      context.spatialIndex,
    );
    const lassoTarget = context.toolOptions?.lassoTarget ?? 'objects';
    if (lassoTarget === 'anchors') {
      const targetPaths = candidates.filter(
        (node): node is PathNode =>
          node.type === 'path' &&
          node.visible !== false &&
          !isNodeEffectivelyLocked(node, nodeById, context.layerStates),
      );
      const nextAnchors = selectAnchorsInLasso(compiledLasso, targetPaths, nodeById, {
        existing: context.selectedAnchors,
        additive: finalSession.additive,
        subtractive: finalSession.subtractive,
      });
      let nextSelection: string[];
      if (nextAnchors.length > 0) {
        const anchorNodeIds = new Set(nextAnchors.map((ref) => ref.nodeId));
        nextSelection = context.canvasNodes
          .filter((node) => anchorNodeIds.has(node.id))
          .map((node) => node.id);
      } else {
        const hasModifier = finalSession.additive || finalSession.subtractive;
        nextSelection = hasModifier ? filterExistingIds(finalSession.initialIds, context.canvasNodes) : [];
      }
      return {
        selection: nextSelection,
        selectedAnchors: nextAnchors,
        activeAnchor: deriveActiveAnchorFromSelection(nextAnchors, context.canvasNodes),
        session: null,
        previewNodes: null,
        guides: [],
        preventDefault: true,
      };
    }
    const clipCache = createLassoClipCache();
    const lassoMode = context.toolOptions?.lassoMode ?? 'crossing';
    const coverageThreshold = context.toolOptions?.lassoCoverageThreshold ?? 0.95;
    const intersectOptions = { mode: lassoMode, coverageThreshold };
    const hits = candidates
      .filter((node) => doesLassoIntersectVisibleNode(compiledLasso, node, nodeById, clipCache, intersectOptions))
      .map((node) => node.id);
    return {
      selection: mergeSelection(finalSession, hits, context.canvasNodes),
      session: null,
      guides: [],
      preventDefault: true,
    };
  },
  onPointerCancel(_event, context) {
    return context.session?.kind === 'lasso-selection' ? { session: null, guides: [] } : {};
  },
  onKeyDown(event, context) {
    return event.key === 'Escape' && context.session?.kind === 'lasso-selection'
      ? { session: null, guides: [], preventDefault: true }
      : {};
  },
  renderOverlay(context) {
    const session = context.session;
    if (session?.kind !== 'lasso-selection') return null;
    const decimator = session.decimator;
    if (decimator) {
      const pointsAttr = formatLassoPreviewSvgPoints(decimator);
      let cachedPoints: Array<{ x: number; y: number }> | null = null;
      return {
        kind: 'lasso',
        pointsAttr,
        get points() {
          if (!cachedPoints) {
            cachedPoints = extractLassoPreviewPoints(decimator);
          }
          return cachedPoints;
        },
      };
    }
    return {
      kind: 'lasso',
      points: session.buffer ? extractLassoPoints(session.buffer) : session.points,
    };
  },
  cursorStyle: () => 'crosshair',
};
