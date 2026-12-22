import type { AnimationClip, ComponentDefinition, DesignNode } from '../../core/document/types';
import { getBackdropBlurRadius } from '../../core/document/styling';
import { resolveComponentClipsPlaybackPolicy } from '../animation/clipResolver';

const DIRECT_TRANSFORM_ANIMATION_PROPERTIES = new Set([
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'scale',
  'opacity',
  'motionPathProgress',
  'motionPathStart',
  'motionPathEnd',
  'motionPathOffset',
]);

function isPathGeometryDomCompatible(node: DesignNode): boolean {
  if (node.type !== 'path') return false;
  const style = node.style as unknown as Record<string, unknown>;
  const trimStart = typeof style.trimStart === 'number' ? style.trimStart : 0;
  const trimEnd = typeof style.trimEnd === 'number' ? style.trimEnd : 100;
  const trimOffset = typeof style.trimOffset === 'number' ? style.trimOffset : 0;
  if (style.arrowStart || style.arrowEnd) return false;
  if (style.strokeAlign !== undefined && style.strokeAlign !== 'center') return false;
  if (
    Math.abs(trimStart) > 0.001 ||
    Math.abs(trimEnd - 100) > 0.001 ||
    Math.abs(trimOffset) > 0.001
  ) return false;
  if (Array.isArray(style.fills) && style.fills.length > 0) return false;
  return true;
}

function isDirectStyleAnimationCompatible(node: DesignNode, property: string): boolean {
  if (!('style' in node) || node.type === 'image') return false;
  const style = node.style as unknown as Record<string, unknown>;
  if (style.borderSides) return false;
  if (style.strokeAlign !== undefined && style.strokeAlign !== 'center') return false;
  if (Array.isArray(style.fills) && style.fills.length > 0) return false;
  if (node.type === 'path') {
    const trimStart = typeof style.trimStart === 'number' ? style.trimStart : 0;
    const trimEnd = typeof style.trimEnd === 'number' ? style.trimEnd : 100;
    const trimOffset = typeof style.trimOffset === 'number' ? style.trimOffset : 0;
    if (style.arrowStart || style.arrowEnd) return false;
    if (style.strokeAlign !== undefined && style.strokeAlign !== 'center') return false;
    if (
      Math.abs(trimStart) > 0.001 ||
      Math.abs(trimEnd - 100) > 0.001 ||
      Math.abs(trimOffset) > 0.001
    ) return false;
  }
  if (property === 'fill') return typeof style.fill === 'string';
  if (property === 'stroke') return typeof style.stroke === 'string';
  if (property === 'strokeWidth') return typeof style.strokeWidth === 'number';
  if (property === 'radius') {
    return (
      (node.type === 'rect' || node.type === 'frame') &&
      typeof style.radius === 'number' &&
      Number.isFinite(style.radius) &&
      !style.cornerRadii &&
      getBackdropBlurRadius(node) <= 0
    );
  }
  return false;
}

/**
 * Some advanced visual channels still require rebuilding SVG definitions/subtrees.
 * Keep those clips on the legacy time-prop path until their exact DOM patchers exist;
 * ordinary transform/opacity/color/simple-path motion uses the imperative renderer.
 */
export function componentAnimationsNeedPreactFrameFallback(
  nodes: readonly DesignNode[],
  components: readonly ComponentDefinition[],
): boolean {
  const componentById = new Map(components.map((component) => [component.id, component]));
  const visitedPaths = new Set<string>();

  const visitComponent = (
    componentId: string,
    instancePath: string,
    ancestorComponentIds: ReadonlySet<string>,
  ): boolean => {
    const component = componentById.get(componentId);
    if (!component || ancestorComponentIds.has(componentId) || visitedPaths.has(instancePath)) return false;
    visitedPaths.add(instancePath);

    const autoplayEntries = resolveComponentClipsPlaybackPolicy(component.animations, {
      hasLogicControl: Boolean(component.nodeLogicEnabled),
    }).filter((entry) => entry.effectiveAutoplay);
    const nodeById = new Map(component.document.nodes.map((node) => [node.id, node]));
    const clipMaskBaseIds = new Set(
      component.document.nodes
        .map((node) => node.clipMaskBaseId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const propertiesByTarget = new Map<string, Set<string>>();

    for (const entry of autoplayEntries) {
      if ((entry.clip.boneTracks?.length ?? 0) > 0) return true;
      for (const track of entry.clip.tracks) {
        let properties = propertiesByTarget.get(track.targetNodeId);
        if (!properties) {
          properties = new Set();
          propertiesByTarget.set(track.targetNodeId, properties);
        }
        properties.add(track.property);
      }
    }

    for (const entry of autoplayEntries) {
      for (const track of entry.clip.tracks) {
        const target = nodeById.get(track.targetNodeId);
        if (!target) return true;
        if (DIRECT_TRANSFORM_ANIMATION_PROPERTIES.has(track.property)) {
          if (
            clipMaskBaseIds.has(target.id) ||
            ('clipContent' in target && Boolean(target.clipContent)) ||
            (target.type === 'text' && (track.property === 'width' || track.property === 'height'))
          ) return true;
          continue;
        }
        if (track.property === 'layerBlur') {
          // The renderer only emits the marked SVG filter when the base artwork
          // already contains exactly one visible, positive-radius layer blur.
          // Animation keyframes cannot create a missing SVG primitive on the DOM path.
          const visibleLayerBlurEffects = (target.effects ?? []).filter(
            (effect) => effect.type === 'layer-blur' && effect.visible !== false,
          );
          const initialLayerBlur = visibleLayerBlurEffects[0];
          const firstKeyframe = [...track.keyframes].sort((a, b) => a.timeMs - b.timeMs)[0];
          if (
            clipMaskBaseIds.has(target.id) ||
            target.type === 'component-instance' ||
            visibleLayerBlurEffects.length !== 1 ||
            initialLayerBlur?.type !== 'layer-blur' ||
            !Number.isFinite(initialLayerBlur.radius) ||
            initialLayerBlur.radius <= 0 ||
            typeof firstKeyframe?.value !== 'number' ||
            !Number.isFinite(firstKeyframe.value) ||
            firstKeyframe.value <= 0
          ) return true;
          continue;
        }
        if (
          track.property === 'fill' ||
          track.property === 'stroke' ||
          track.property === 'strokeWidth' ||
          track.property === 'radius'
        ) {
          if (clipMaskBaseIds.has(target.id) || !isDirectStyleAnimationCompatible(target, track.property)) return true;
          continue;
        }
        if (track.property === 'pathMorph') {
          if (!isPathGeometryDomCompatible(target)) return true;
          const peerProperties = propertiesByTarget.get(track.targetNodeId);
          if (
            peerProperties?.has('fill') ||
            peerProperties?.has('stroke') ||
            peerProperties?.has('strokeWidth')
          ) return true;
          continue;
        }
        return true;
      }
    }

    const nextAncestors = new Set(ancestorComponentIds);
    nextAncestors.add(componentId);
    for (const child of component.document.nodes) {
      if (
        child.type === 'component-instance' &&
        visitComponent(child.componentId, `${instancePath}__${child.id}`, nextAncestors)
      ) return true;
    }
    return false;
  };

  for (const node of nodes) {
    if (
      node.type === 'component-instance' &&
      visitComponent(node.componentId, node.id, new Set())
    ) return true;
  }
  return false;
}



export function documentHasAnyAnimations(
  nodes: readonly DesignNode[],
  components: readonly ComponentDefinition[],
  pageClip?: AnimationClip | null,
): boolean {
  const clipIsAnimated = (clip: AnimationClip | null | undefined) =>
    Boolean(
      clip &&
        (clip.tracks.some((track) => track.keyframes.length >= 2) ||
          (clip.motionPaths !== undefined && clip.motionPaths.some((path) => path.points.length >= 2)) ||
          (clip.boneTracks !== undefined && clip.boneTracks.some((track) => track.keyframes.length >= 2))),
    );
  if (clipIsAnimated(pageClip)) return true;
  const componentById = new Map(components.map((component) => [component.id, component]));
  const visit = (list: readonly DesignNode[], visited: Set<string>, depth: number): boolean => {
    if (depth > 12) return false;
    for (const node of list) {
      if (node.type !== 'component-instance' || visited.has(node.componentId)) continue;
      const component = componentById.get(node.componentId);
      if (!component) continue;
      if (component.animations?.length) {
        const resolved = resolveComponentClipsPlaybackPolicy(component.animations, {
          hasLogicControl: Boolean(component.nodeLogicEnabled),
        });
        if (resolved.some((entry) => entry.effectiveAutoplay)) return true;
      }
      const next = new Set(visited);
      next.add(node.componentId);
      if (visit(component.document.nodes, next, depth + 1)) return true;
    }
    return false;
  };
  return visit(nodes, new Set(), 0);
}
