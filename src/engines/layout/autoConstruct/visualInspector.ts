import type { DesignNode } from '../../../core/document/types';
import { isOutOfFlowPosition } from '../childNormalization';
import type {
  AutoLayoutBounds,
  AutoLayoutNodeDisplacement,
  AutoLayoutVisualInspectionReport,
  AutoLayoutVisualInspectionStatus,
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

function boxesOverlapStrictly(a: AutoLayoutBounds, b: AutoLayoutBounds): boolean {
  const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return xOverlap > 1 && yOverlap > 1;
}

/**
 * Performs pre-commit visual inspection comparing the pre-construction visual bounds
 * of the container and its normalized children against the post-construction solved
 * Auto-Layout bounds. Validates X/Y position, width/height changes, scale changes,
 * container stability, content area & padding bounds, out-of-flow/overlay stability,
 * new unintended overlaps, and preservation of intentional pre-existing overlaps.
 */
export function inspectAutoLayoutConstruction(
  beforeContainer: DesignNode,
  beforeNormalizedChildren: readonly DesignNode[],
  afterNodes: readonly DesignNode[],
  tolerancePx = 4,
): AutoLayoutVisualInspectionReport {
  const afterById = new Map(afterNodes.map((n) => [n.id, n]));
  const afterContainer = afterById.get(beforeContainer.id) ?? beforeContainer;

  const containerBoundsStable =
    Math.abs(afterContainer.x - beforeContainer.x) <= 0.5 &&
    Math.abs(afterContainer.y - beforeContainer.y) <= 0.5 &&
    Math.abs(afterContainer.width - beforeContainer.width) <= 0.5 &&
    Math.abs(afterContainer.height - beforeContainer.height) <= 0.5;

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

  for (const beforeChild of beforeNormalizedChildren) {
    const afterChild = afterById.get(beforeChild.id);
    if (!afterChild) {
      pushBlocking(`Layer "${beforeChild.name}" is missing from constructed output.`);
      continue;
    }

    const before = toBounds(beforeChild);
    const after = toBounds(afterChild);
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
      (after.x < contentLeft - 1 ||
        after.y < contentTop - 1 ||
        after.x + after.width > contentRight + 1 ||
        after.y + after.height > contentBottom + 1);

    const overflowsContainer =
      !isOutOfFlow &&
      (after.x < afterContainer.x - 0.5 ||
        after.y < afterContainer.y - 0.5 ||
        after.x + after.width > afterContainer.x + afterContainer.width + 0.5 ||
        after.y + after.height > afterContainer.y + afterContainer.height + 0.5);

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

  // Verify intentional pre-existing overlaps (e.g. badges, ornaments, overlays) remain preserved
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
    displacements,
    warnings,
    blockingReasons,
    summaryText,
  };
}
