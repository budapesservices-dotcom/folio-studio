import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  DesignTokenCollection,
  DocumentRigPoseInput,
  FolioDocument,
} from '../../core/document/types';
import { resolveComponentInstanceNodes } from '../../core/document/components';
import { getBackdropBlurRadius } from '../../core/document/styling';
// Rig/path-skinning evaluation is loaded only for documents that actually contain
// animated or rigged component instances; the ordinary DOM patcher stays lightweight.
import { computeAutoLayoutNodes } from '../layout/autoLayout';
import { resolveComponentClipsPlaybackPolicy } from '../animation/clipResolver';
import { evaluateComponentInstanceWithRigsAtTime } from '../animation/evaluator';
import {
  applyPrototypeOverrideToNode,
  applyPrototypeOverridesToNodes,
  type PrototypeNodeOverride,
} from '../prototype/overrideResolution';

export interface CanvasComponentAnimationFrameTarget {
  /** Full instance ancestry, e.g. "hero__icon". Unique across sibling instances. */
  readonly instancePath: string;
  /** Component child nodes as rendered at the initial (t=0) pose. */
  readonly baseNodes: readonly DesignNode[];
  /** Component child nodes evaluated for the current frame. */
  readonly nodes: readonly DesignNode[];
}

export interface EvaluateCanvasComponentAnimationFramesOptions {
  readonly document: Pick<FolioDocument, 'nodes'>;
  readonly components: readonly ComponentDefinition[];
  readonly timeMs: number;
  readonly tokens?: DesignTokenCollection;
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly instanceRigPosesByPath?: Readonly<Record<string, Readonly<DocumentRigPoseInput>>>;
  readonly includeOffCanvasNodes?: boolean;
  /** Reused by the SVG DOM cache and invalidated when its source inputs change. */
  readonly baseNodesByPath: Map<string, readonly DesignNode[]>;
}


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

const MAX_COMPONENT_RECURSION_DEPTH = 16;
const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});

export async function preloadCanvasComponentAnimationFramesRuntime(): Promise<void> {
  // Importing this module has already loaded the component evaluator dependencies.
}

/**
 * Resolve/evaluate one Component Instance using the same precedence and runtime
 * evaluator as Canvas artwork. Layout is applied after motion, matching NodeArtwork.
 */
function evaluateInstanceNodesAtTime(
  instance: ComponentInstanceNode,
  instancePath: string,
  timeMs: number,
  options: EvaluateCanvasComponentAnimationFramesOptions,
  componentById: ReadonlyMap<string, ComponentDefinition>,
): readonly DesignNode[] | null {
  const component = componentById.get(instance.componentId);
  if (!component) return null;

  const effectiveInstance = applyPrototypeOverrideToNode(
    instance,
    options.nodeOverrides?.[instancePath],
  ) as ComponentInstanceNode;
  const resolvedBase = resolveComponentInstanceNodes(
    effectiveInstance,
    component,
    options.tokens,
  );
  const hasAnimations = Boolean(component.animations && component.animations.length > 0);
  const hasRigs = Boolean(component.document.rigs && component.document.rigs.length > 0);

  let resolvedRaw: readonly DesignNode[] = resolvedBase;
  if (hasAnimations || hasRigs) {
    const instanceComponent: ComponentDefinition = {
      ...component,
      document: { ...component.document, nodes: [...resolvedBase] },
    };
    resolvedRaw = evaluateComponentInstanceWithRigsAtTime(
      instanceComponent,
      instancePath,
      timeMs,
      options.instanceRigPosesByPath?.[instancePath] ?? EMPTY_RIG_POSES,
      {
        hasLogicControl: Boolean(component.nodeLogicEnabled),
        evaluateAnimations: hasAnimations,
      },
    ).document.nodes;
  }

  const laidOut = resolvedRaw.some((node) => node.layout && node.layout.mode !== 'none')
    ? computeAutoLayoutNodes([...resolvedRaw], {
        breakpoint: 'desktop',
        tokens: options.tokens,
        canvasWidth: component.document.width,
      })
    : [...resolvedRaw];
  const includeOffCanvasNodes = options.includeOffCanvasNodes ?? true;
  const visibleChildren = includeOffCanvasNodes
    ? laidOut
    : laidOut.filter((node) => node.onCanvas !== false);

  return applyPrototypeOverridesToNodes(
    visibleChildren,
    options.nodeOverrides,
    `${instancePath}__`,
  );
}

/**
 * Build per-instance component poses without touching Preact state. Paths include
 * every parent instance ID, so two instances with the same child node IDs remain
 * completely isolated. Base nodes are cached at t=0 until Canvas inputs invalidate
 * the cache.
 */
export function evaluateCanvasComponentAnimationFrames(
  options: EvaluateCanvasComponentAnimationFramesOptions,
): CanvasComponentAnimationFrameTarget[] {
  const componentById = new Map(options.components.map((component) => [component.id, component]));
  const result: CanvasComponentAnimationFrameTarget[] = [];

  const visit = (
    instance: ComponentInstanceNode,
    instancePath: string,
    depth: number,
    visitedComponentIds: ReadonlySet<string>,
  ): void => {
    if (depth >= MAX_COMPONENT_RECURSION_DEPTH || visitedComponentIds.has(instance.componentId)) {
      return;
    }
    const component = componentById.get(instance.componentId);
    if (!component) return;

    let baseNodes = options.baseNodesByPath.get(instancePath);
    if (!baseNodes) {
      baseNodes = evaluateInstanceNodesAtTime(instance, instancePath, 0, options, componentById) ?? [];
      options.baseNodesByPath.set(instancePath, baseNodes);
    }
    const hasTimeBasedAnimations = Boolean(component.animations && component.animations.length > 0);
    const nodes = options.timeMs === 0 || !hasTimeBasedAnimations
      ? baseNodes
: (evaluateInstanceNodesAtTime(instance, instancePath, options.timeMs, options, componentById) ?? baseNodes);

    result.push({ instancePath, baseNodes, nodes });

    const baseNodeById = new Map(baseNodes.map((node) => [node.id, node]));
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(instance.componentId);
    for (const child of nodes) {
      if (child.type !== 'component-instance') continue;
      const baseChild = baseNodeById.get(child.id);
      if (!baseChild || baseChild.type !== 'component-instance' ||
          baseChild.componentId !== child.componentId) {
        continue;
      }
      visit(
        child,
        `${instancePath}__${child.id}`,
        depth + 1,
        nextVisited,
      );
    }
  };

  for (const node of options.document.nodes) {
    if (node.type === 'component-instance') {
      visit(node, node.id, 0, new Set());
    }
  }

  return result;
}
