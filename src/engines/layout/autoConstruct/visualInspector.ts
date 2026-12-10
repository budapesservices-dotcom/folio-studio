import type { DesignNode } from '../../../core/document/types';
import { computeTextVisualBounds } from '../../../core/document/typography';
import { hasExplicitChildSizing, isOutOfFlowPosition, isUnconfiguredDefaultTextNode } from '../childNormalization';
import { serializeCanonicalValue } from './canonicalSignature';
import {
  AUTO_LAYOUT_NUMERIC_EPSILON_PX,
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
  type AutoLayoutBounds,
  type AutoLayoutNodeDisplacement,
  type AutoLayoutVisualInspectionReport,
  type AutoLayoutVisualInspectionStatus,
  type VisualInspectionOptions,
} from './types';

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

function toBounds(node: DesignNode): AutoLayoutBounds {
  return {
    x: roundPx(node.x),
    y: roundPx(node.y),
    width: roundPx(node.width),
    height: roundPx(node.height),
  };
}

/** Text may use a taller layout box for vertical alignment; validate its visible glyphs. */
function toVisualBounds(node: DesignNode): AutoLayoutBounds {
  if (node.type === 'text') {
    const bounds = computeTextVisualBounds(node);
    return {
      x: roundPx(bounds.x),
      y: roundPx(bounds.y),
      width: roundPx(bounds.width),
      height: roundPx(bounds.height),
    };
  }
  return toBounds(node);
}

function boxesOverlapStrictly(a: AutoLayoutBounds, b: AutoLayoutBounds): boolean {
  const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return xOverlap > 1 && yOverlap > 1;
}

/**
 * Strips ONLY allowed structural/layout/geometry fields from a node so any
 * unintended mutation to visual/content properties (rotation, opacity, visibility,
 * locked state, text content, typography, fill, stroke, radius, effects, filters,
 * blendMode, surface3d, assetId, componentId, overrides, clip/mask, tokenBindings)
 * is deterministically detected.
 */
function buildVisualPropertyFingerprint(
  node: DesignNode,
  ignoreClipMaskBaseId: boolean,
  ignoreScaledVectorPoints: boolean,
): string {
  const record = { ...(node as unknown as Record<string, unknown>) };
  delete record.x;
  delete record.y;
  delete record.width;
  delete record.height;
  delete record.parentId;
  delete record.layout;
  delete record.layoutChild;
  if (ignoreClipMaskBaseId) {
    delete record.clipMaskBaseId;
  }
  if (ignoreScaledVectorPoints && node.type === 'path') {
    delete record.points;
    delete record.subpaths;
  }
  return serializeCanonicalValue(record);
}

function checkVisualPropertyPreservation(
  before: DesignNode,
  after: DesignNode,
  allowedReboundClipMaskBaseIds?: ReadonlyMap<string, string>,
): string | null {
  if (before.type !== after.type) {
    return `Layer "${before.name}" changed type from "${before.type}" to "${after.type}".`;
  }
  const allowedClipBase = allowedReboundClipMaskBaseIds?.get(before.id);
  const clipReboundAllowed =
    allowedClipBase !== undefined && after.clipMaskBaseId === allowedClipBase;
  const sizeChanged =
    Math.abs(before.width - after.width) > 1e-4 ||
    Math.abs(before.height - after.height) > 1e-4;

  const beforeFp = buildVisualPropertyFingerprint(before, clipReboundAllowed, sizeChanged);
  const afterFp = buildVisualPropertyFingerprint(after, clipReboundAllowed, sizeChanged);
  if (beforeFp !== afterFp) {
    return `Layer "${before.name}" had non-structural visual or content properties modified during layout conversion.`;
  }
  return null;
}

function validateSubtreeHierarchyAndPaintOrder(
  afterNodes: readonly DesignNode[],
  scopedIds: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  const afterById = new Map<string, DesignNode>();
  const indexById = new Map<string, number>();

  for (let i = 0; i < afterNodes.length; i += 1) {
    const n = afterNodes[i];
    if (afterById.has(n.id)) {
      errors.push(`Duplicate node ID "${n.id}" detected in constructed output.`);
    }
    afterById.set(n.id, n);
    indexById.set(n.id, i);
  }

  for (const id of scopedIds) {
    const node = afterById.get(id);
    if (!node) continue;
    if (node.parentId) {
      if (node.parentId === node.id) {
        errors.push(`Layer "${node.name}" references itself as parent.`);
        continue;
      }
      if (!afterById.has(node.parentId)) {
        errors.push(`Layer "${node.name}" references missing parent "${node.parentId}".`);
        continue;
      }
      const parentIdx = indexById.get(node.parentId)!;
      const nodeIdx = indexById.get(node.id)!;
      if (parentIdx > nodeIdx) {
        errors.push(`Layer "${node.name}" appears before its parent "${node.parentId}" in paint order.`);
      }
      // Cycle check along full ancestor chain
      const visited = new Set<string>([node.id]);
      let cursor: string | null | undefined = node.parentId;
      while (cursor) {
        if (visited.has(cursor)) {
          errors.push(`Parent-child cycle detected involving layer "${node.name}".`);
          break;
        }
        visited.add(cursor);
        cursor = afterById.get(cursor)?.parentId;
      }
    }
  }

  return errors;
}

/**
 * Performs comprehensive pre-commit visual inspection comparing pre-construction visual
 * geometry and visual/content properties against the post-construction solved Auto-Layout
 * document. Validates:
 * - Global X/Y position, width/height, and scale stability
 * - Non-structural visual & content property preservation (rotation, text, typography,
 *   fill, stroke, radius, effects, opacity, assetId, componentId/overrides, clip/mask, visibility)
 * - Container bounds, content area, padding bounds, and clipping behavior
 * - Out-of-flow/overlay stability, unintended overlaps, and intentional overlap preservation
 * - Relative Z-order preservation for overlapping layers (or full set for Overlay/Freeform)
 * - Parent-child hierarchy integrity, cycle freedom, and parent-before-child paint order
 * - Stability of affected Auto-Layout ancestors and unselected siblings
 */
export function inspectAutoLayoutConstruction(
  beforeContainer: DesignNode,
  beforeNormalizedChildren: readonly DesignNode[],
  afterNodes: readonly DesignNode[],
  tolerancePx = DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
  options?: VisualInspectionOptions,
): AutoLayoutVisualInspectionReport {
  const afterById = new Map(afterNodes.map((n) => [n.id, n]));
  const afterIndexById = new Map(afterNodes.map((n, idx) => [n.id, idx]));
  const afterContainer = afterById.get(beforeContainer.id) ?? beforeContainer;

  const containerBoundsStable =
    Math.abs(afterContainer.x - beforeContainer.x) <= AUTO_LAYOUT_NUMERIC_EPSILON_PX &&
    Math.abs(afterContainer.y - beforeContainer.y) <= AUTO_LAYOUT_NUMERIC_EPSILON_PX &&
    Math.abs(afterContainer.width - beforeContainer.width) <= AUTO_LAYOUT_NUMERIC_EPSILON_PX &&
    Math.abs(afterContainer.height - beforeContainer.height) <= AUTO_LAYOUT_NUMERIC_EPSILON_PX;

  const pad = afterContainer.layout?.padding ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
  const contentLeft = afterContainer.x + pad.left;
  const contentTop = afterContainer.y + pad.top;
  const contentRight = afterContainer.x + afterContainer.width - pad.right;
  const contentBottom = afterContainer.y + afterContainer.height - pad.bottom;

  const displacements: AutoLayoutNodeDisplacement[] = [];
  const warnings: string[] = [];
  const blockingReasons: string[] = [];

  const pushBlocking = (reason: string) => {
    blockingReasons.push(reason);
    warnings.push(reason);
  };

  if (!containerBoundsStable) {
    pushBlocking(
      `Container "${beforeContainer.name}" bounds changed from (${beforeContainer.x}, ${beforeContainer.y}, ${beforeContainer.width}×${beforeContainer.height}) to (${afterContainer.x}, ${afterContainer.y}, ${afterContainer.width}×${afterContainer.height}).`,
    );
  }

  let noContentOverflow = true;
  let noPaddingBreach = true;
  let outOfFlowStable = true;
  let visualPropertiesPreserved = true;
  let zOrderPreserved = true;
  let hierarchyValid = true;
  let affectedSiblingsStable = true;

  const inspectedChildIdSet = new Set<string>();
  const beforeChildOrder = new Map<string, number>();

  for (let idx = 0; idx < beforeNormalizedChildren.length; idx += 1) {
    const beforeChild = beforeNormalizedChildren[idx];
    inspectedChildIdSet.add(beforeChild.id);
    beforeChildOrder.set(beforeChild.id, idx);

    const afterChild = afterById.get(beforeChild.id);
    if (!afterChild) {
      pushBlocking(`Layer "${beforeChild.name}" is missing from constructed output.`);
      continue;
    }

    const propError = checkVisualPropertyPreservation(
      beforeChild,
      afterChild,
      options?.allowedReboundClipMaskBaseIds,
    );
    if (propError) {
      visualPropertiesPreserved = false;
      pushBlocking(propError);
    }

    const beforeLayout = toBounds(beforeChild);
    const afterLayout = toBounds(afterChild);
    // Use glyph geometry only for a factory-default text box that this clipped
    // Frame's horizontal Stack has deliberately normalized to fixed-width / hug-height.
    // All manually-sized and non-clipped text keeps strict layout-box validation.
    const useClippedTextGlyphBounds =
      options?.allowTextGlyphBoundsForClippedContainer === true &&
      afterContainer.type === 'frame' &&
      afterContainer.clipContent === true &&
      beforeChild.type === 'text' &&
      afterChild.type === 'text' &&
      isUnconfiguredDefaultTextNode(beforeChild) &&
      !hasExplicitChildSizing(beforeChild) &&
      afterChild.layoutChild?.widthMode === 'fixed' &&
      afterChild.layoutChild?.heightMode === 'hug';
    const before = useClippedTextGlyphBounds ? toVisualBounds(beforeChild) : beforeLayout;
    const after = useClippedTextGlyphBounds ? toVisualBounds(afterChild) : afterLayout;
    const afterOverflowBounds = useClippedTextGlyphBounds ? after : afterLayout;
    const dx = roundPx(after.x - before.x);
    const dy = roundPx(after.y - before.y);
    const dw = roundPx(after.width - before.width);
    const dh = roundPx(after.height - before.height);
    const distancePx = roundPx(Math.hypot(dx, dy));
    const sizeDeltaPx = roundPx(Math.max(Math.abs(dw), Math.abs(dh)));
    const scaleX = roundPx(after.width / Math.max(1, before.width));
    const scaleY = roundPx(after.height / Math.max(1, before.height));
    const wasOutOfFlow = isOutOfFlowPosition(beforeChild.layoutChild?.position);
    const isOutOfFlow = isOutOfFlowPosition(afterChild.layoutChild?.position);

    const penetratesPadding =
      !isOutOfFlow &&
      (afterOverflowBounds.x < contentLeft - 1 ||
        afterOverflowBounds.y < contentTop - 1 ||
        afterOverflowBounds.x + afterOverflowBounds.width > contentRight + 1 ||
        afterOverflowBounds.y + afterOverflowBounds.height > contentBottom + 1);

    const overflowsContainer =
      !isOutOfFlow &&
      (afterOverflowBounds.x < afterContainer.x - 0.5 ||
        afterOverflowBounds.y < afterContainer.y - 0.5 ||
        afterOverflowBounds.x + afterOverflowBounds.width > afterContainer.x + afterContainer.width + 0.5 ||
        afterOverflowBounds.y + afterOverflowBounds.height > afterContainer.y + afterContainer.height + 0.5);

    const overflowsContentArea = overflowsContainer || penetratesPadding;

    displacements.push({
      nodeId: beforeChild.id,
      nodeName: beforeChild.name,
      before,
      after,
      dx,
      dy,
      dw,
      dh,
      distancePx,
      sizeDeltaPx,
      scaleX,
      scaleY,
      isOutOfFlow,
      overflowsContentArea,
      penetratesPadding,
    });

    if (wasOutOfFlow && !isOutOfFlow) {
      outOfFlowStable = false;
      pushBlocking(
        `Out-of-flow layer "${beforeChild.name}" lost its explicit absolute/fixed positioning.`,
      );
    }

    if (isOutOfFlow && (distancePx > tolerancePx || sizeDeltaPx > tolerancePx)) {
      outOfFlowStable = false;
      pushBlocking(
        `Overlay/out-of-flow layer "${beforeChild.name}" changed position or size (Δpos ${distancePx}px, Δsize ${sizeDeltaPx}px).`,
      );
    }

    if (distancePx > tolerancePx) {
      pushBlocking(
        `Layer "${beforeChild.name}" shifted by ${distancePx}px (Δx ${dx}px, Δy ${dy}px), exceeding ${tolerancePx}px tolerance.`,
      );
    } else if (distancePx > 1) {
      warnings.push(
        `Layer "${beforeChild.name}" shifted by ${distancePx}px within ${tolerancePx}px tolerance.`,
      );
    }

    if (sizeDeltaPx > tolerancePx) {
      const kindLabel = beforeChild.type === 'text' ? 'Text layer' : 'Layer';
      pushBlocking(
        `${kindLabel} "${beforeChild.name}" size changed by ${sizeDeltaPx}px (Δw ${dw}px, Δh ${dh}px), exceeding ${tolerancePx}px tolerance.`,
      );
    } else if (sizeDeltaPx > 1) {
      warnings.push(
        `Layer "${beforeChild.name}" size adjusted by ${sizeDeltaPx}px (Δw ${dw}px, Δh ${dh}px) within ${tolerancePx}px tolerance.`,
      );
    }

    if (penetratesPadding) {
      noPaddingBreach = false;
      noContentOverflow = false;
      pushBlocking(
        `In-flow layer "${beforeChild.name}" penetrates container padding or exits content area (${roundPx(contentRight - contentLeft)}×${roundPx(contentBottom - contentTop)}px).`,
      );
    } else if (overflowsContainer) {
      noContentOverflow = false;
      pushBlocking(
        `In-flow layer "${beforeChild.name}" overflows container "${beforeContainer.name}" bounds.`,
      );
    }
  }

  // Verify no two in-flow children that were previously disjoint now collide
  const inFlowDisplacements = displacements.filter((d) => !d.isOutOfFlow);
  let noUnintendedOverlaps = true;
  for (let i = 0; i < inFlowDisplacements.length; i += 1) {
    for (let j = i + 1; j < inFlowDisplacements.length; j += 1) {
      const a = inFlowDisplacements[i];
      const b = inFlowDisplacements[j];
      const overlappedBefore = boxesOverlapStrictly(a.before, b.before);
      const overlappedAfter = boxesOverlapStrictly(a.after, b.after);
      if (!overlappedBefore && overlappedAfter) {
        noUnintendedOverlaps = false;
        pushBlocking(
          `In-flow layers "${a.nodeName}" and "${b.nodeName}" overlap after Auto-Layout construction.`,
        );
      }
    }
  }

  // Verify intentional pre-existing overlaps AND Z-order preservation
  let intentionalOverlapsPreserved = true;
  for (let i = 0; i < displacements.length; i += 1) {
    for (let j = i + 1; j < displacements.length; j += 1) {
      const a = displacements[i];
      const b = displacements[j];
      const overlappedBefore = boxesOverlapStrictly(a.before, b.before);
      const overlappedAfter = boxesOverlapStrictly(a.after, b.after);
      if (overlappedBefore && !overlappedAfter) {
        intentionalOverlapsPreserved = false;
        pushBlocking(
          `Intentional overlap between "${a.nodeName}" and "${b.nodeName}" was lost after Auto-Layout construction.`,
        );
      }
      if (overlappedBefore || options?.enforceFullZOrder) {
        const beforeIdxA = beforeChildOrder.get(a.nodeId);
        const beforeIdxB = beforeChildOrder.get(b.nodeId);
        const afterIdxA = afterIndexById.get(a.nodeId);
        const afterIdxB = afterIndexById.get(b.nodeId);
        if (
          beforeIdxA !== undefined &&
          beforeIdxB !== undefined &&
          afterIdxA !== undefined &&
          afterIdxB !== undefined &&
          (beforeIdxA < beforeIdxB) !== (afterIdxA < afterIdxB)
        ) {
          zOrderPreserved = false;
          pushBlocking(
            `Paint/Z-order between "${a.nodeName}" and "${b.nodeName}" inverted after layout conversion.`,
          );
        }
      }
    }
  }

  // Verify affected ancestors & unselected siblings (when converting inside existing Auto-Layout parents)
  if (options?.additionalBaselineNodes && options.additionalBaselineNodes.length > 0) {
    const ancestorIdSet = new Set(options.affectedAncestorIds ?? []);
    for (const baselineNode of options.additionalBaselineNodes) {
      if (
        baselineNode.id === beforeContainer.id ||
        inspectedChildIdSet.has(baselineNode.id)
      ) {
        continue;
      }
      const afterNode = afterById.get(baselineNode.id);
      if (!afterNode) {
        affectedSiblingsStable = false;
        pushBlocking(`Affected layer "${baselineNode.name}" is missing from constructed output.`);
        continue;
      }

      const propErr = checkVisualPropertyPreservation(
        baselineNode,
        afterNode,
        options.allowedReboundClipMaskBaseIds,
      );
      if (propErr) {
        visualPropertiesPreserved = false;
        affectedSiblingsStable = false;
        pushBlocking(propErr);
      }

      if (!baselineNode.visible || baselineNode.onCanvas === false) {
        continue;
      }

      const dx = roundPx(afterNode.x - baselineNode.x);
      const dy = roundPx(afterNode.y - baselineNode.y);
      const dw = roundPx(afterNode.width - baselineNode.width);
      const dh = roundPx(afterNode.height - baselineNode.height);
      const dist = roundPx(Math.hypot(dx, dy));
      const sizeDelta = roundPx(Math.max(Math.abs(dw), Math.abs(dh)));

      if (dist > tolerancePx || sizeDelta > tolerancePx) {
        affectedSiblingsStable = false;
        const roleLabel = ancestorIdSet.has(baselineNode.id) ? 'Ancestor container' : 'Unselected sibling';
        pushBlocking(
          `${roleLabel} "${baselineNode.name}" shifted or resized (Δpos ${dist}px, Δsize ${sizeDelta}px), exceeding ${tolerancePx}px tolerance.`,
        );
      }

      // Check padding/overflow bounds for siblings inside affected Auto-Layout ancestors
      if (
        afterNode.parentId &&
        ancestorIdSet.has(afterNode.parentId) &&
        !isOutOfFlowPosition(afterNode.layoutChild?.position)
      ) {
        const parentAfter = afterById.get(afterNode.parentId);
        if (parentAfter?.layout && parentAfter.layout.mode !== 'none') {
          const pPad = parentAfter.layout.padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
          const pLeft = parentAfter.x + pPad.left;
          const pTop = parentAfter.y + pPad.top;
          const pRight = parentAfter.x + parentAfter.width - pPad.right;
          const pBottom = parentAfter.y + parentAfter.height - pPad.bottom;
          if (
            afterNode.x < pLeft - 1 ||
            afterNode.y < pTop - 1 ||
            afterNode.x + afterNode.width > pRight + 1 ||
            afterNode.y + afterNode.height > pBottom + 1
          ) {
            affectedSiblingsStable = false;
            noPaddingBreach = false;
            noContentOverflow = false;
            pushBlocking(
              `Sibling "${afterNode.name}" breaches padding or overflows ancestor "${parentAfter.name}".`,
            );
          }
        }
      }
    }
  }

  // Verify parent-child integrity, cycle freedom, and parent-before-child paint order
  const hierarchyScope = new Set<string>([
    beforeContainer.id,
    ...inspectedChildIdSet,
    ...(options?.verifyHierarchyIds ?? []),
    ...(options?.affectedAncestorIds ?? []),
  ]);
  const hierarchyErrors = validateSubtreeHierarchyAndPaintOrder(afterNodes, hierarchyScope);
  if (hierarchyErrors.length > 0) {
    hierarchyValid = false;
    for (const err of hierarchyErrors) {
      pushBlocking(err);
    }
  }

  const totalInspectedNodeCount = displacements.length;
  const maxDisplacementPx =
    totalInspectedNodeCount > 0
      ? Math.max(...displacements.map((d) => d.distancePx))
      : 0;
  const maxSizeDeltaPx =
    totalInspectedNodeCount > 0
      ? Math.max(...displacements.map((d) => d.sizeDeltaPx))
      : 0;
  const meanDisplacementPx =
    totalInspectedNodeCount > 0
      ? roundPx(
          displacements.reduce((sum, d) => sum + d.distancePx, 0) /
            totalInspectedNodeCount,
        )
      : 0;
  const zeroJumpNodeCount = displacements.filter(
    (d) => d.distancePx <= 1 && d.sizeDeltaPx <= 1,
  ).length;

  const isBlocked =
    blockingReasons.length > 0 ||
    !containerBoundsStable ||
    !noUnintendedOverlaps ||
    !intentionalOverlapsPreserved ||
    !noContentOverflow ||
    !noPaddingBreach ||
    !outOfFlowStable ||
    !visualPropertiesPreserved ||
    !zOrderPreserved ||
    !hierarchyValid ||
    !affectedSiblingsStable ||
    maxDisplacementPx > tolerancePx ||
    maxSizeDeltaPx > tolerancePx;

  const status: AutoLayoutVisualInspectionStatus = isBlocked
    ? 'BLOCKED'
    : maxDisplacementPx > 1 || maxSizeDeltaPx > 1 || warnings.length > 0
      ? 'WARNING'
      : 'PASS';

  const passed = status !== 'BLOCKED';

  const summaryText =
    status === 'PASS'
      ? `Visual check passed · Δ pos ${maxDisplacementPx}px, Δ size ${maxSizeDeltaPx}px (${zeroJumpNodeCount}/${totalInspectedNodeCount} layers at 0px jump)`
      : status === 'WARNING'
        ? `Visual check warning · Δ pos ${maxDisplacementPx}px, Δ size ${maxSizeDeltaPx}px (within ${tolerancePx}px tolerance)`
        : `Visual check blocked · ${blockingReasons[0] ?? `Δ pos ${maxDisplacementPx}px, Δ size ${maxSizeDeltaPx}px (tolerance ${tolerancePx}px)`}`;

  return {
    status,
    passed,
    tolerancePx,
    maxDisplacementPx,
    maxSizeDeltaPx,
    meanDisplacementPx,
    zeroJumpNodeCount,
    totalInspectedNodeCount,
    containerBoundsStable,
    noUnintendedOverlaps,
    intentionalOverlapsPreserved,
    noContentOverflow,
    noPaddingBreach,
    outOfFlowStable,
    visualPropertiesPreserved,
    zOrderPreserved,
    hierarchyValid,
    affectedSiblingsStable,
    displacements,
    warnings,
    blockingReasons,
    summaryText,
  };
}
