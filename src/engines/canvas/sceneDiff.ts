import type { DesignNode } from '../../core/document/types';
import { hasSvgFilterEffects } from '../../core/document/styling';

/**
 * Checks whether a single node update affects ONLY visual styling / presentation
 * (e.g. fill, fills, stroke, strokeWidth, opacity, radius, effects, cssFilters,
 * blendMode, layerColor, name) and leaves geometry, hierarchy, visibility,
 * lock state, clipping/masking, layout, responsive, token bindings, text layout,
 * vector paths, and component instance structure completely unchanged.
 *
 * When true for every changed index in a document update, the Canvas engine can
 * safely preserve its Auto-Layout geometry, effective layer states, clip-mask map,
 * frame-clip map, render order, and spatial index without O(N) recomputation.
 */
export function isVisualStyleOnlyNodeChange(prev: DesignNode, next: DesignNode): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.type !== next.type ||
    prev.parentId !== next.parentId ||
    prev.x !== next.x ||
    prev.y !== next.y ||
    prev.width !== next.width ||
    prev.height !== next.height ||
    prev.rotation !== next.rotation ||
    prev.visible !== next.visible ||
    prev.locked !== next.locked ||
    prev.onCanvas !== next.onCanvas ||
    prev.clipMaskBaseId !== next.clipMaskBaseId ||
    prev.clipMaskMode !== next.clipMaskMode ||
    ('clipContent' in prev ? prev.clipContent : undefined) !==
      ('clipContent' in next ? next.clipContent : undefined) ||
    ('isContainer' in prev ? prev.isContainer : undefined) !==
      ('isContainer' in next ? next.isContainer : undefined) ||
    ('isSection' in prev ? prev.isSection : undefined) !==
      ('isSection' in next ? next.isSection : undefined) ||
    prev.layout !== next.layout ||
    prev.layoutChild !== next.layoutChild ||
    prev.responsive !== next.responsive ||
    prev.tokenBindings !== next.tokenBindings
  ) {
    return false;
  }

  // Check type-specific geometry / structural fields
  if (prev.type === 'text' && next.type === 'text') {
    if (
      prev.text !== next.text ||
      prev.style.fontSize !== next.style.fontSize ||
      prev.style.fontFamily !== next.style.fontFamily ||
      prev.style.fontWeight !== next.style.fontWeight ||
      prev.style.letterSpacing !== next.style.letterSpacing ||
      prev.style.lineHeight !== next.style.lineHeight ||
      prev.style.textAlign !== next.style.textAlign ||
      prev.style.textTransform !== next.style.textTransform ||
      prev.style.textWrap !== next.style.textWrap
    ) {
      return false;
    }
  } else if (prev.type === 'path' && next.type === 'path') {
    if (
      prev.points !== next.points ||
      prev.subpaths !== next.subpaths ||
      prev.closed !== next.closed
    ) {
      return false;
    }
  } else if (prev.type === 'component-instance' && next.type === 'component-instance') {
    if (
      prev.componentId !== next.componentId ||
      prev.variantSelection !== next.variantSelection ||
      prev.slotAssignments !== next.slotAssignments ||
      prev.overrides !== next.overrides
    ) {
      return false;
    }
  } else if (prev.type === 'image' && next.type === 'image') {
    if (
      prev.assetId !== next.assetId ||
      prev.alt !== next.alt ||
      prev.naturalWidth !== next.naturalWidth ||
      prev.naturalHeight !== next.naturalHeight ||
      prev.style.fit !== next.style.fit ||
      prev.style.objectPositionX !== next.style.objectPositionX ||
      prev.style.objectPositionY !== next.style.objectPositionY
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Inspects two document node arrays and returns the indices of changed nodes
 * ONLY if the entire transition is a visual-style-only update (identical length,
 * identical ID order, and every changed node passes isVisualStyleOnlyNodeChange).
 * Returns `null` if any structural, geometric, layout, visibility, or clipping
 * property changed (requiring full Canvas scene recomputation).
 */
export function findVisualStyleOnlyChangedIndices(
  prevNodes: readonly DesignNode[],
  nextNodes: readonly DesignNode[],
): number[] | null {
  if (prevNodes === nextNodes) return [];
  if (prevNodes.length !== nextNodes.length) return null;

  const changedIndices: number[] = [];
  for (let i = 0; i < prevNodes.length; i += 1) {
    const prev = prevNodes[i];
    const next = nextNodes[i];
    if (prev === next) continue;
    if (!isVisualStyleOnlyNodeChange(prev, next)) {
      return null;
    }
    changedIndices.push(i);
  }
  return changedIndices;
}

/**
 * Returns true if a node generates any SVG <defs> entry in NodeStyleDefs
 * (gradient fills, SVG filter effects, rounded image clipPath, or inside-stroke path clipPath).
 * Solid-color shapes without filters return false.
 */
export function nodeHasStyleDefs(node: DesignNode): boolean {
  if (node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'path') {
    const fills = node.style.fills;
    if (fills && fills.length > 0) {
      for (let i = 0; i < fills.length; i += 1) {
        const p = fills[i];
        if (
          p.visible !== false &&
          (p.type === 'linear-gradient' || p.type === 'radial-gradient' || p.type === 'image' || p.type === 'video')
        ) {
          return true;
        }
      }
    }
  }
  if (
    node.type === 'path' &&
    node.style.strokeAlign === 'inside' &&
    node.style.strokeWidth > 0 &&
    node.style.stroke !== 'none'
  ) {
    return true;
  }
  if (
    node.type === 'image' &&
    ((node.style.radius ?? 0) > 0 ||
      Boolean(
        node.style.cornerRadii &&
          (node.style.cornerRadii.topLeft > 0 ||
            node.style.cornerRadii.topRight > 0 ||
            node.style.cornerRadii.bottomRight > 0 ||
            node.style.cornerRadii.bottomLeft > 0),
      ))
  ) {
    return true;
  }
  if (node.surface3d?.enabled) {
    return true;
  }
  return hasSvgFilterEffects(node);
}
