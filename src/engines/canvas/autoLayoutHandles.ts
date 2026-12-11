export function resolveAutoLayoutReorder(
  container: DesignNode,
  draggedNode: DesignNode,
  pointer: { readonly x: number; readonly y: number },
  nodes: readonly DesignNode[],
  layerStates?: ReadonlyMap<string, EffectiveLayerState>,
  escapeMargin: number = REORDER_ESCAPE_MARGIN,
  nodeById?: ReadonlyMap<string, DesignNode>,
): AutoLayoutReorderSlot | null {
  if (!isAutoLayoutContainer(container)) return null;
  if (draggedNode.parentId !== container.id || isOutOfFlow(draggedNode)) return null;

  // Reorder geometry is authored in the container's layout space. Convert the world pointer
  // through the container's full ancestor + own transform so scaled/rotated parent Frames
  // cannot move the insertion target away from the pointer.
  const containerWorldMatrix = nodeById ? computeNodeWorldMatrix(container, nodeById) : null;
  const localPointer = containerWorldMatrix
    ? worldPointToLocal(containerWorldMatrix, pointer) ?? pointer
    : pointer;
  const localScaleX = containerWorldMatrix ? Math.hypot(containerWorldMatrix[0], containerWorldMatrix[1]) : 1;
  const localScaleY = containerWorldMatrix ? Math.hypot(containerWorldMatrix[2], containerWorldMatrix[3]) : 1;
  const localEscapeX = escapeMargin / Math.max(1e-6, localScaleX);
  const localEscapeY = escapeMargin / Math.max(1e-6, localScaleY);

  // Escape check: preserve a consistent world-space escape margin at any parent scale.
  if (
    localPointer.x < container.x - localEscapeX ||
    localPointer.x > container.x + container.width + localEscapeX ||
    localPointer.y < container.y - localEscapeY ||
    localPointer.y > container.y + container.height + localEscapeY
  ) {
    return null;
  }

  const logicalChildren = getLogicalFlowChildren(container, nodes, layerStates);
  if (logicalChildren.length < 2) return null;

  const layout = container.layout;
  const visualChildren = isReverseFlex(layout) ? [...logicalChildren].reverse() : logicalChildren;
  const remainingVisual = visualChildren.filter((c) => c.id !== draggedNode.id);
  if (remainingVisual.length === 0) return null;

  const is2D = layout.mode === 'grid' || (layout.mode === 'flex' && layout.wrap === 'wrap');
  const isRow = layout.mode === 'grid' || isRowFlex(layout);

  let bestVisualIndex = 0;
  let indicatorLine: { x1: number; y1: number; x2: number; y2: number };
  let orientation: 'vertical' | 'horizontal' = isRow ? 'vertical' : 'horizontal';

  if (!is2D) {
    // 1D Flex row or column: compare pointer along main axis against each sibling midpoint
    const sortedWithIdx = remainingVisual.map((node, visualIdx) => ({ node, visualIdx }));
    if (isRow) {
      let insertIdx = remainingVisual.length;
      for (let i = 0; i < sortedWithIdx.length; i += 1) {
        const sibling = sortedWithIdx[i].node;
        if (localPointer.x < sibling.x + sibling.width / 2) {
          insertIdx = i;
          break;
        }
      }
      bestVisualIndex = insertIdx;
      const prev = insertIdx > 0 ? remainingVisual[insertIdx - 1] : null;
      const next = insertIdx < remainingVisual.length ? remainingVisual[insertIdx] : null;
      const lineX =
        prev && next
          ? (prev.x + prev.width + next.x) / 2
          : prev
            ? prev.x + prev.width + Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2))
            : next!.x - Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2));
      const refTop = Math.min(prev?.y ?? Infinity, next?.y ?? Infinity);
      const refBottom = Math.max(
        prev ? prev.y + prev.height : -Infinity,
        next ? next.y + next.height : -Infinity,
      );
      indicatorLine = {
        x1: lineX,
        y1: Number.isFinite(refTop) ? refTop : container.y + layout.padding.top,
        x2: lineX,
        y2: Number.isFinite(refBottom) ? refBottom : container.y + container.height - layout.padding.bottom,
      };
      orientation = 'vertical';
    } else {
      let insertIdx = remainingVisual.length;
      for (let i = 0; i < sortedWithIdx.length; i += 1) {
        const sibling = sortedWithIdx[i].node;
        if (localPointer.y < sibling.y + sibling.height / 2) {
          insertIdx = i;
          break;
        }
      }
      bestVisualIndex = insertIdx;
      const prev = insertIdx > 0 ? remainingVisual[insertIdx - 1] : null;
      const next = insertIdx < remainingVisual.length ? remainingVisual[insertIdx] : null;
      const lineY =
        prev && next
          ? (prev.y + prev.height + next.y) / 2
          : prev
            ? prev.y + prev.height + Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2))
            : next!.y - Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2));
      const refLeft = Math.min(prev?.x ?? Infinity, next?.x ?? Infinity);
      const refRight = Math.max(
        prev ? prev.x + prev.width : -Infinity,
        next ? next.x + next.width : -Infinity,
      );
      indicatorLine = {
        x1: Number.isFinite(refLeft) ? refLeft : container.x + layout.padding.left,
        y1: lineY,
        x2: Number.isFinite(refRight) ? refRight : container.x + container.width - layout.padding.right,
        y2: lineY,
      };
      orientation = 'horizontal';
    }
  } else {
    // 2D Grid or Wrapped Flex: find nearest sibling card in 2D space, then split left/right (or top/bottom for wrapped column)
    let nearestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remainingVisual.length; i += 1) {
      const sibling = remainingVisual[i];
      const cx = sibling.x + sibling.width / 2;
      const cy = sibling.y + sibling.height / 2;
      const dist = Math.hypot(localPointer.x - cx, localPointer.y - cy);
      if (dist < bestDist) {
        bestDist = dist;
        nearestIdx = i;
      }
    }
    const anchor = remainingVisual[nearestIdx];
    if (isRow) {
      const placeAfter = localPointer.x >= anchor.x + anchor.width / 2;
      bestVisualIndex = placeAfter ? nearestIdx + 1 : nearestIdx;
      const halfGap = Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2));
      const lineX = placeAfter ? anchor.x + anchor.width + halfGap : anchor.x - halfGap;
      indicatorLine = {
        x1: lineX,
        y1: anchor.y,
        x2: lineX,
        y2: anchor.y + anchor.height,
      };
      orientation = 'vertical';
    } else {
      const placeAfter = localPointer.y >= anchor.y + anchor.height / 2;
      bestVisualIndex = placeAfter ? nearestIdx + 1 : nearestIdx;
      const halfGap = Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2));
      const lineY = placeAfter ? anchor.y + anchor.height + halfGap : anchor.y - halfGap;
      indicatorLine = {
        x1: anchor.x,
        y1: lineY,
        x2: anchor.x + anchor.width,
        y2: lineY,
      };
      orientation = 'horizontal';
    }
  }

  const move = resolveNativeMoveForVisualSlot(container, logicalChildren, draggedNode.id, bestVisualIndex);
  const displaySlotNumber = bestVisualIndex + 1;
  const localStart = { x: indicatorLine.x1, y: indicatorLine.y1 };
  const localEnd = { x: indicatorLine.x2, y: indicatorLine.y2 };
  const worldStart = containerWorldMatrix ? applyMatrixToPoint(containerWorldMatrix, localStart) : localStart;
  const worldEnd = containerWorldMatrix ? applyMatrixToPoint(containerWorldMatrix, localEnd) : localEnd;
  const worldIndicatorLine = {
    x1: worldStart.x,
    y1: worldStart.y,
    x2: worldEnd.x,
    y2: worldEnd.y,
  };
  const worldHudPoint = {
    x: (worldStart.x + worldEnd.x) / 2,
    y: Math.min(worldStart.y, worldEnd.y),
  };

  return {
    containerId: container.id,
    draggedId: draggedNode.id,
    move,
    visualSlotIndex: bestVisualIndex,
    displaySlotNumber,
    isNoOp: move === null,
    orientation,
    indicatorLine: worldIndicatorLine,
    hudPoint: worldHudPoint,
    hudText: move === null ? `Slot #${displaySlotNumber}` : `Move to #${displaySlotNumber}`,
  };
}export function resolveAutoLayoutReorder(
  container: DesignNode,
  draggedNode: DesignNode,
  pointer: { readonly x: number; readonly y: number },
  nodes: readonly DesignNode[],
  layerStates?: ReadonlyMap<string, EffectiveLayerState>,
  escapeMargin: number = REORDER_ESCAPE_MARGIN,
  nodeById?: ReadonlyMap<string, DesignNode>,
): AutoLayoutReorderSlot | null {
  if (!isAutoLayoutContainer(container)) return null;
  if (draggedNode.parentId !== container.id || isOutOfFlow(draggedNode)) return null;

  // Reorder geometry is authored in the container's layout space. Convert the world pointer
  // through the container's full ancestor + own transform so scaled/rotated parent Frames
  // cannot move the insertion target away from the pointer.
  const containerWorldMatrix = nodeById ? computeNodeWorldMatrix(container, nodeById) : null;
  const localPointer = containerWorldMatrix
    ? worldPointToLocal(containerWorldMatrix, pointer) ?? pointer
    : pointer;
  const localScaleX = containerWorldMatrix ? Math.hypot(containerWorldMatrix[0], containerWorldMatrix[1]) : 1;
  const localScaleY = containerWorldMatrix ? Math.hypot(containerWorldMatrix[2], containerWorldMatrix[3]) : 1;
  const localEscapeX = escapeMargin / Math.max(1e-6, localScaleX);
  const localEscapeY = escapeMargin / Math.max(1e-6, localScaleY);

  // Escape check: preserve a consistent world-space escape margin at any parent scale.
  if (
    localPointer.x < container.x - localEscapeX ||
    localPointer.x > container.x + container.width + localEscapeX ||
    localPointer.y < container.y - localEscapeY ||
    localPointer.y > container.y + container.height + localEscapeY
  ) {
    return null;
  }

  const logicalChildren = getLogicalFlowChildren(container, nodes, layerStates);
  if (logicalChildren.length < 2) return null;

  const layout = container.layout;
  const visualChildren = isReverseFlex(layout) ? [...logicalChildren].reverse() : logicalChildren;
  const remainingVisual = visualChildren.filter((c) => c.id !== draggedNode.id);
  if (remainingVisual.length === 0) return null;

  const is2D = layout.mode === 'grid' || (layout.mode === 'flex' && layout.wrap === 'wrap');
  const isRow = layout.mode === 'grid' || isRowFlex(layout);

  let bestVisualIndex = 0;
  let indicatorLine: { x1: number; y1: number; x2: number; y2: number };
  let orientation: 'vertical' | 'horizontal' = isRow ? 'vertical' : 'horizontal';

  if (!is2D) {
    // 1D Flex row or column: compare pointer along main axis against each sibling midpoint
    const sortedWithIdx = remainingVisual.map((node, visualIdx) => ({ node, visualIdx }));
    if (isRow) {
      let insertIdx = remainingVisual.length;
      for (let i = 0; i < sortedWithIdx.length; i += 1) {
        const sibling = sortedWithIdx[i].node;
        if (localPointer.x < sibling.x + sibling.width / 2) {
          insertIdx = i;
          break;
        }
      }
      bestVisualIndex = insertIdx;
      const prev = insertIdx > 0 ? remainingVisual[insertIdx - 1] : null;
      const next = insertIdx < remainingVisual.length ? remainingVisual[insertIdx] : null;
      const lineX =
        prev && next
          ? (prev.x + prev.width + next.x) / 2
          : prev
            ? prev.x + prev.width + Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2))
            : next!.x - Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2));
      const refTop = Math.min(prev?.y ?? Infinity, next?.y ?? Infinity);
      const refBottom = Math.max(
        prev ? prev.y + prev.height : -Infinity,
        next ? next.y + next.height : -Infinity,
      );
      indicatorLine = {
        x1: lineX,
        y1: Number.isFinite(refTop) ? refTop : container.y + layout.padding.top,
        x2: lineX,
        y2: Number.isFinite(refBottom) ? refBottom : container.y + container.height - layout.padding.bottom,
      };
      orientation = 'vertical';
    } else {
      let insertIdx = remainingVisual.length;
      for (let i = 0; i < sortedWithIdx.length; i += 1) {
        const sibling = sortedWithIdx[i].node;
        if (localPointer.y < sibling.y + sibling.height / 2) {
          insertIdx = i;
          break;
        }
      }
      bestVisualIndex = insertIdx;
      const prev = insertIdx > 0 ? remainingVisual[insertIdx - 1] : null;
      const next = insertIdx < remainingVisual.length ? remainingVisual[insertIdx] : null;
      const lineY =
        prev && next
          ? (prev.y + prev.height + next.y) / 2
          : prev
            ? prev.y + prev.height + Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2))
            : next!.y - Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2));
      const refLeft = Math.min(prev?.x ?? Infinity, next?.x ?? Infinity);
      const refRight = Math.max(
        prev ? prev.x + prev.width : -Infinity,
        next ? next.x + next.width : -Infinity,
      );
      indicatorLine = {
        x1: Number.isFinite(refLeft) ? refLeft : container.x + layout.padding.left,
        y1: lineY,
        x2: Number.isFinite(refRight) ? refRight : container.x + container.width - layout.padding.right,
        y2: lineY,
      };
      orientation = 'horizontal';
    }
  } else {
    // 2D Grid or Wrapped Flex: find nearest sibling card in 2D space, then split left/right (or top/bottom for wrapped column)
    let nearestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remainingVisual.length; i += 1) {
      const sibling = remainingVisual[i];
      const cx = sibling.x + sibling.width / 2;
      const cy = sibling.y + sibling.height / 2;
      const dist = Math.hypot(localPointer.x - cx, localPointer.y - cy);
      if (dist < bestDist) {
        bestDist = dist;
        nearestIdx = i;
      }
    }
    const anchor = remainingVisual[nearestIdx];
    if (isRow) {
      const placeAfter = localPointer.x >= anchor.x + anchor.width / 2;
      bestVisualIndex = placeAfter ? nearestIdx + 1 : nearestIdx;
      const halfGap = Math.min(6, Math.max(2, (layout.columnGap ?? layout.gap) / 2));
      const lineX = placeAfter ? anchor.x + anchor.width + halfGap : anchor.x - halfGap;
      indicatorLine = {
        x1: lineX,
        y1: anchor.y,
        x2: lineX,
        y2: anchor.y + anchor.height,
      };
      orientation = 'vertical';
    } else {
      const placeAfter = localPointer.y >= anchor.y + anchor.height / 2;
      bestVisualIndex = placeAfter ? nearestIdx + 1 : nearestIdx;
      const halfGap = Math.min(6, Math.max(2, (layout.rowGap ?? layout.gap) / 2));
      const lineY = placeAfter ? anchor.y + anchor.height + halfGap : anchor.y - halfGap;
      indicatorLine = {
        x1: anchor.x,
        y1: lineY,
        x2: anchor.x + anchor.width,
        y2: lineY,
      };
      orientation = 'horizontal';
    }
  }

  const move = resolveNativeMoveForVisualSlot(container, logicalChildren, draggedNode.id, bestVisualIndex);
  const displaySlotNumber = bestVisualIndex + 1;
  const localStart = { x: indicatorLine.x1, y: indicatorLine.y1 };
  const localEnd = { x: indicatorLine.x2, y: indicatorLine.y2 };
  const worldStart = containerWorldMatrix ? applyMatrixToPoint(containerWorldMatrix, localStart) : localStart;
  const worldEnd = containerWorldMatrix ? applyMatrixToPoint(containerWorldMatrix, localEnd) : localEnd;
  const worldIndicatorLine = {
    x1: worldStart.x,
    y1: worldStart.y,
    x2: worldEnd.x,
    y2: worldEnd.y,
  };
  const worldHudPoint = {
    x: (worldStart.x + worldEnd.x) / 2,
    y: Math.min(worldStart.y, worldEnd.y),
  };

  return {
    containerId: container.id,
    draggedId: draggedNode.id,
    move,
    visualSlotIndex: bestVisualIndex,
    displaySlotNumber,
    isNoOp: move === null,
    orientation,
    indicatorLine: worldIndicatorLine,
    hudPoint: worldHudPoint,
    hudText: move === null ? `Slot #${displaySlotNumber}` : `Move to #${displaySlotNumber}`,
  };
}