/**
 * V2.3 Phase 2 — Freeform visual drag for flow children inside Stack/Grid (Auto-Layout) containers.
 *
 * Pointer deltas (world space) are converted into parent-local space with the Phase 1
 * `worldDeltaToParentLocal` helper and written to `visualOffset` ONLY. The layout slot
 * (`x`/`y`/`width`/`height`), siblings, gap/padding, `layoutChild.position` and the container's
 * layout mode are never touched, so Auto Layout keeps owning the slot.
 */

import type { DesignNode } from '../../../core/document/types';
import {
  computeAncestorChainMatrix,
  worldDeltaToParentLocal,
} from '../../../core/transform';
import { isAutoLayoutContainer } from '../autoLayoutHandles';

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Returns the single flow-child drag root inside an Auto-Layout container, else `null`.
 * Out-of-flow (absolute / fixed / sticky) children keep the legacy free-move path.
 */
export function resolveFlowChildVisualDragRoot(
  movingRoots: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode | null {
  if (movingRoots.length !== 1) return null;
  const root = movingRoots[0];
  const pos = root.layoutChild?.position;
  if (pos === 'absolute' || pos === 'fixed' || pos === 'sticky') return null;
  if (!root.parentId) return null;
  const parent = nodeById.get(root.parentId);
  return parent && isAutoLayoutContainer(parent) ? root : null;
}

/**
 * Applies a world-space pointer delta to `startRoot.visualOffset` (parent-local space).
 * Returns a clone differing from `startRoot` ONLY by `visualOffset`.
 */
export function applyWorldDeltaToVisualOffset(
  startRoot: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  worldDx: number,
  worldDy: number,
): DesignNode {
  const local =
    worldDeltaToParentLocal(computeAncestorChainMatrix(startRoot, nodeById), { x: worldDx, y: worldDy }) ??
    { x: worldDx, y: worldDy };
  return {
    ...startRoot,
    visualOffset: {
      x: round2((startRoot.visualOffset?.x ?? 0) + local.x),
      y: round2((startRoot.visualOffset?.y ?? 0) + local.y),
    },
  };
}
