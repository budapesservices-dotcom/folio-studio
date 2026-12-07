import type { DesignNode } from '../../../core/document/types';
import { isOutOfFlowPosition } from '../childNormalization';
import type {
  AutoLayoutBounds,
  AutoLayoutNodeDisplacement,
  AutoLayoutVisualInspectionReport,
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
 * Auto-Layout bounds.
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

  const displacements: AutoLayoutNodeDisplacement[] = [];
  const warnings: string[] = [];

  if (!containerBoundsStable) {
    warnings.push(
      `Container "${beforeContainer.name}" bounds changed from (${beforeContainer.x}, ${beforeContainer.y}, ${beforeContainer.width}×${beforeContainer.height}) to (${afterContainer.x}, ${afterContainer.y}, ${afterContainer.width}×${afterContainer.height}).`,
    );
  }

  for (const beforeChild of beforeNormalizedChildren) {
    const afterChild = afterById.get(beforeChild.id);
    if (!afterChild) continue;

    const before = toBounds(beforeChild);
    const after = toBounds(afterChild);
    const dx = roundPx(after.x - before.x);
    const dy = roundPx(after.y - before.y);
    const dw = roundPx(after.width - before.width);
    const dh = roundPx(after.height - before.height);
    const distancePx = roundPx(Math.hypot(dx, dy));
    const isOutOfFlow = isOutOfFlowPosition(afterChild.layoutChild?.position);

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
      isOutOfFlow,
    });

    if (distancePx > tolerancePx) {
      warnings.push(
        `Layer "${beforeChild.name}" shifted by ${distancePx}px (Δx ${dx}px, Δy ${dy}px), exceeding ${tolerancePx}px tolerance.`,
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
        warnings.push(
          `In-flow layers "${a.nodeName}" and "${b.nodeName}" overlap after Auto-Layout construction.`,
        );
      }
    }
  }

  const totalInspectedNodeCount = displacements.length;
  const maxDisplacementPx =
    totalInspectedNodeCount > 0
      ? Math.max(...displacements.map((d) => d.distancePx))
      : 0;
  const meanDisplacementPx =
    totalInspectedNodeCount > 0
      ? roundPx(
          displacements.reduce((sum, d) => sum + d.distancePx, 0) /
            totalInspectedNodeCount,
        )
      : 0;
  const zeroJumpNodeCount = displacements.filter((d) => d.distancePx <= 1).length;

  const passed =
    containerBoundsStable &&
    noUnintendedOverlaps &&
    maxDisplacementPx <= tolerancePx;

  const summaryText = passed
    ? `Visual check passed · Δ max ${maxDisplacementPx}px (${zeroJumpNodeCount}/${totalInspectedNodeCount} layers at 0px jump)`
    : `Visual shift detected · Δ max ${maxDisplacementPx}px (tolerance ${tolerancePx}px)`;

  return {
    passed,
    tolerancePx,
    maxDisplacementPx,
    meanDisplacementPx,
    zeroJumpNodeCount,
    totalInspectedNodeCount,
    containerBoundsStable,
    noUnintendedOverlaps,
    displacements,
    warnings,
    summaryText,
  };
}
