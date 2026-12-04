/**
 * Pure, framework-independent planning helpers for composite 3D SVG filter
 * rendering of `group` containers and conservative 3D filter bounds calculation.
 *
 * Strictly zero Preact/React/DOM imports so Canvas SVG rendering and offscreen
 * artwork rendering share a single deterministic source of truth.
 */

import type { DesignNode, GroupNode } from '../../core/document/types';
import {
  computeSurface3DFilterBleed,
  hasSurface3DSvgFilterEffects,
  isSurface3DTiltActive,
} from '../effects3d';

export interface CompositeNodeEntry {
  readonly kind: 'node';
  readonly node: DesignNode;
  readonly stopAtAncestorId?: string;
}

export interface CompositeFilteredGroupEntry {
  readonly kind: 'filtered-group';
  readonly group: GroupNode;
  readonly stopAtAncestorId?: string;
  readonly entries: CompositeRenderEntry[];
}

export type CompositeRenderEntry = CompositeNodeEntry | CompositeFilteredGroupEntry;

export interface Surface3DFilterBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function getFilteredGroupAncestorChain(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): GroupNode[] {
  if (!node.parentId) return [];
  const chain: GroupNode[] = [];
  const visited = new Set<string>([node.id]);
  let current = nodeById.get(node.parentId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.type === 'group' && hasSurface3DSvgFilterEffects(current.surface3d)) {
      chain.push(current);
    }
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/**
 * Partitions a paint-ordered `renderNodes` list into a composite render tree
 * whenever one or more `group` nodes have active 3D SVG filter effects (bevel,
 * directional lighting, or 3D extrusion).
 *
 * Returns `null` on the fast path when no group has an active 3D SVG filter so
 * callers keep zero-allocation flat rendering with zero behavior change.
 */
export function buildCompositeGroupRenderPlan(
  renderNodes: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): CompositeRenderEntry[] | null {
  let hasAnyFilteredGroup = false;
  for (const candidate of nodeById.values()) {
    if (candidate.type === 'group' && hasSurface3DSvgFilterEffects(candidate.surface3d)) {
      hasAnyFilteredGroup = true;
      break;
    }
  }
  if (!hasAnyFilteredGroup) {
    return null;
  }

  const rootEntries: CompositeRenderEntry[] = [];
  const openStack: CompositeFilteredGroupEntry[] = [];

  for (const node of renderNodes) {
    // Filtered groups wrap their descendants via CompositeFilteredGroupEntry
    // rather than painting a standalone invisible primitive.
    if (node.type === 'group' && hasSurface3DSvgFilterEffects(node.surface3d)) {
      continue;
    }

    const chain = getFilteredGroupAncestorChain(node, nodeById);

    // Match the longest common prefix with currently open filtered-group frames.
    let sharedDepth = 0;
    while (
      sharedDepth < openStack.length &&
      sharedDepth < chain.length &&
      openStack[sharedDepth].group.id === chain[sharedDepth].id
    ) {
      sharedDepth += 1;
    }

    while (openStack.length > sharedDepth) {
      openStack.pop();
    }

    while (openStack.length < chain.length) {
      const group = chain[openStack.length];
      const enclosing = openStack.length > 0 ? openStack[openStack.length - 1] : undefined;
      const frame: CompositeFilteredGroupEntry = {
        kind: 'filtered-group',
        group,
        stopAtAncestorId: enclosing?.group.id,
        entries: [],
      };
      if (enclosing) {
        enclosing.entries.push(frame);
      } else {
        rootEntries.push(frame);
      }
      openStack.push(frame);
    }

    const currentGroup = openStack.length > 0 ? openStack[openStack.length - 1] : undefined;
    const item: CompositeNodeEntry = {
      kind: 'node',
      node,
      stopAtAncestorId: currentGroup?.group.id,
    };
    if (currentGroup) {
      currentGroup.entries.push(item);
    } else {
      rootEntries.push(item);
    }
  }

  return rootEntries;
}

/**
 * Strips mask or frame-clip IDs already applied on an enclosing filtered-group
 * wrapper so they are never double-applied to descendants, while preserving
 * child-local masks/clips inside the composite 3D filter.
 */
export function stripInheritedClipIds(
  ids: readonly string[],
  inheritedIds: readonly string[],
): readonly string[] {
  if (ids.length === 0 || inheritedIds.length === 0) return ids;
  const inheritedSet = new Set(inheritedIds);
  let hasMatch = false;
  for (let i = 0; i < ids.length; i += 1) {
    if (inheritedSet.has(ids[i])) {
      hasMatch = true;
      break;
    }
  }
  if (!hasMatch) return ids;
  return ids.filter((id) => !inheritedSet.has(id));
}

function isDescendantOf(
  candidate: DesignNode,
  ancestorId: string,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  let parentId = candidate.parentId;
  const visited = new Set<string>([candidate.id]);
  while (parentId && !visited.has(parentId)) {
    if (parentId === ancestorId) return true;
    visited.add(parentId);
    parentId = nodeById.get(parentId)?.parentId;
  }
  return false;
}

/**
 * Computes conservative `userSpaceOnUse` SVG `<filter>` bounds for any node
 * (including `group` containers whose descendants may exceed stored group bounds,
 * rotated/tilted shapes, stroked paths, and extruded layers) so 3D lighting and
 * extrusion never clip on the Main Canvas.
 */
export function computeSurface3DNodeFilterBounds(
  node: DesignNode,
  allNodes: readonly DesignNode[],
  existingNodeById?: ReadonlyMap<string, DesignNode>,
): Surface3DFilterBounds {
  let minX = node.x;
  let minY = node.y;
  let maxX = node.x + Math.max(1, node.width);
  let maxY = node.y + Math.max(1, node.height);
  let maxStrokePad =
    node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'path'
      ? Math.ceil(node.style.strokeWidth || 0)
      : 0;

  if (node.type === 'group') {
    const nodeById = existingNodeById ?? new Map(allNodes.map((item) => [item.id, item]));
    for (const candidate of allNodes) {
      if (candidate.id === node.id || candidate.onCanvas === false) continue;
      if (!isDescendantOf(candidate, node.id, nodeById)) continue;
      minX = Math.min(minX, candidate.x);
      minY = Math.min(minY, candidate.y);
      maxX = Math.max(maxX, candidate.x + Math.max(1, candidate.width));
      maxY = Math.max(maxY, candidate.y + Math.max(1, candidate.height));
      if (
        candidate.type === 'rect' ||
        candidate.type === 'frame' ||
        candidate.type === 'ellipse' ||
        candidate.type === 'path'
      ) {
        maxStrokePad = Math.max(maxStrokePad, Math.ceil(candidate.style.strokeWidth || 0));
      }
    }
  }

  const boxW = Math.max(1, maxX - minX);
  const boxH = Math.max(1, maxY - minY);
  const bleed = computeSurface3DFilterBleed(node.surface3d);
  const hasRotationOrTilt =
    Math.abs(node.rotation || 0) > 0.01 ||
    isSurface3DTiltActive(node.surface3d) ||
    node.type === 'group' ||
    node.type === 'component-instance';
  const rotExtra = hasRotationOrTilt ? Math.ceil(Math.hypot(boxW, boxH) * 0.25) : 0;
  const pad = bleed + maxStrokePad + rotExtra;

  return {
    x: minX - pad,
    y: minY - pad,
    width: boxW + pad * 2,
    height: boxH + pad * 2,
  };
}
