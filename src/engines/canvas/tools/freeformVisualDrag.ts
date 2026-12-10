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

function isFlowChildInsideAutoLayout(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  const pos = node.layoutChild?.position;
  if (pos === 'absolute' || pos === 'fixed' || pos === 'sticky') return false;
  if (!node.parentId) return false;
  const parent = nodeById.get(node.parentId);
  return Boolean(parent && isAutoLayoutContainer(parent));
}

/**
 * Returns all moving roots when EVERY moving root is an in-flow child inside an Auto-Layout
 * container (supports both single-child and multi-child freeform visual drag inside Stack/Grid).
 * Returns an empty array if any root is freeform or out-of-flow (`absolute`/`fixed`/`sticky`).
 */
export function resolveFlowChildVisualDragRoots(
  movingRoots: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  if (movingRoots.length === 0) return [];
  return movingRoots.every((root) => isFlowChildInsideAutoLayout(root, nodeById))
    ? [...movingRoots]
    : [];
}

/**
 * Returns the single flow-child drag root inside an Auto-Layout container, else `null`.
 * Out-of-flow (absolute / fixed / sticky) children keep the legacy free-move path.
 */
export function resolveFlowChildVisualDragRoot(
  movingRoots: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode | null {
  if (movingRoots.length !== 1) return null;
  const roots = resolveFlowChildVisualDragRoots(movingRoots, nodeById);
  return roots[0] ?? null;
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
