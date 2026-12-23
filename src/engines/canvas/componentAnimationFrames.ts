import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  DesignTokenCollection,
  DocumentRigPoseInput,
  FolioDocument,
} from '../../core/document/types';
import { resolveComponentInstanceNodes } from '../../core/document/components';
// Rig/path-skinning evaluation is loaded only for documents that actually contain
// animated or rigged component instances; the ordinary DOM patcher stays lightweight.
import { computeAutoLayoutNodes } from '../layout/autoLayout';
import { evaluateComponentInstanceWithRigsAtTime } from '../animation/evaluator/runtimeEvaluation';
import { registerComponentRigEvaluator } from '../animation/componentRigEvaluationBridge';
import {
  applyPrototypeOverrideToNode,
  applyPrototypeOverridesToNodes,
  type PrototypeNodeOverride,
} from '../prototype/overrideResolution';

registerComponentRigEvaluator(evaluateComponentInstanceWithRigsAtTime);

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


export { componentAnimationsNeedPreactFrameFallback } from './componentAnimationPolicy';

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
