import type { ComponentDefinition, DesignNode, DesignTokenCollection, DocumentRigPoseInput, FolioDocument, PathNode } from '../../core/document/types';
import type { DocumentRigsEvaluationResult } from '../rig';
import { computeCanvasTiltTransformProps } from '../effects3d';
import { computeSvgFilterRegion, getVisibleEffects } from '../../core/document/styling';
import {
  createPathPointsSvgSerializationScratch,
  serializePathPointsToSvgDCompactWithScratch,
  type PathPointsSvgSerializationScratch,
} from '../../core/document/vector';
import {
  resolveNodeEffectiveSvgTransform,
  resolveNodeRuntimeSvgTransform,
} from './transformUtils';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import { applyPrototypeOverrideToNode } from '../prototype/overrideResolution';
import type { CanvasAnimationFrame } from './animationFrameBridge';
type ComponentAnimationFramesModule = typeof import('./componentAnimationFrames');
type CanvasComponentAnimationFrameTarget = import('./componentAnimationFrames').CanvasComponentAnimationFrameTarget;

let componentAnimationFramesModule: ComponentAnimationFramesModule | null = null;
let componentAnimationFramesPromise: Promise<ComponentAnimationFramesModule> | null = null;
const framePatchSequenceBySvg = new WeakMap<SVGSVGElement, number>();

function loadComponentAnimationFrames(): Promise<ComponentAnimationFramesModule> {
  if (componentAnimationFramesModule) return Promise.resolve(componentAnimationFramesModule);
  if (!componentAnimationFramesPromise) {
    componentAnimationFramesPromise = import('./componentAnimationFrames').then((module) => {
      componentAnimationFramesModule = module;
      return module;
    }).catch((error: unknown) => {
      componentAnimationFramesPromise = null;
      throw error;
    });
  }
  return componentAnimationFramesPromise;
}

export function preloadCanvasAnimationFrameRuntime(options: {
  componentWorkload?: boolean;
} = {}): Promise<void> {
  if (!options.componentWorkload) return Promise.resolve();
  return loadComponentAnimationFrames().then((module) =>
    module.preloadCanvasComponentAnimationFramesRuntime(),
  );
}

function componentTreeHasAnimatedWorkload(
  nodes: readonly DesignNode[],
  components: readonly ComponentDefinition[],
  visitedComponentIds: ReadonlySet<string> = new Set(),
): boolean {
  const componentById = new Map(components.map((component) => [component.id, component]));
  for (const node of nodes) {
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    if (
      Boolean(component.document.rigs?.length) ||
      Boolean(component.animations?.some((clip) =>
        clip.tracks.length > 0 || (clip.boneTracks?.length ?? 0) > 0,
      ))
    ) return true;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(component.id);
    if (componentTreeHasAnimatedWorkload(component.document.nodes, components, nextVisited)) return true;
  }
  return false;
}

interface CanvasNodeDomTargets {
  visual: SVGGElement | null;
  mainPaths: SVGPathElement[];
  hitPaths: SVGPathElement[];
  fillTargets: SVGElement[];
  strokeTargets: SVGElement[];
  radiusTargets: SVGRectElement[];
  hasPatchedTransform: boolean;
  hasPatchedOpacity: boolean;
  hasPatchedStyles: boolean;
  hasPatchedEffects: boolean;
}

interface ComponentNodeMapsCache {
  readonly baseNodesById: Map<string, DesignNode>;
  readonly evaluatedNodesById: Map<string, DesignNode>;
  baseNodes: readonly DesignNode[] | null;
  evaluatedNodes: readonly DesignNode[] | null;
}

interface BoneDomTargets {
  polygon?: SVGPolygonElement;
  spine?: SVGLineElement;
  head?: SVGGElement;
  tail?: SVGGElement;
  rotateLine?: SVGLineElement;
  rotateKnob?: SVGCircleElement;
  label?: SVGGElement;
  labelText?: SVGTextElement;
}

interface CanvasAnimationDomCache {
  dirty: boolean;
  nodeWrappers: Map<string, SVGGElement>;
  /** SVG mask-definition copies of a node, keyed by the same scoped node ID. */
  maskBaseWrappersById: Map<string, SVGGElement[]>;
  componentNodeWrappers: Map<string, SVGGElement>;
  baseComponentNodesByPath: Map<string, readonly DesignNode[]>;
  componentNodeMapsByPath: Map<string, ComponentNodeMapsCache>;
  componentBaseFrames: readonly CanvasComponentAnimationFrameTarget[] | null;
  componentBaseSignature: {
    document: FolioDocument;
    components: readonly ComponentDefinition[];
    tokens?: DesignTokenCollection;
    nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
    instanceRigPosesByPath?: Readonly<Record<string, Readonly<DocumentRigPoseInput>>>;
  } | null;
  ancestorTransformGroups: SVGGElement[];
  ancestorRuntimeGroupsByPath: Map<string, Map<string, SVGGElement[]>>;
  boneTargets: Map<string, Map<string, BoneDomTargets>>;
  boneConnectors: Map<string, SVGLineElement>;
  baseDocument: FolioDocument | null;
  baseNodesById: Map<string, DesignNode>;
  pathScratchByElement: WeakMap<SVGPathElement, PathPointsSvgSerializationScratch>;
  nodeTargetsByWrapper: WeakMap<SVGGElement, CanvasNodeDomTargets>;
  layerBlurFiltersById: Map<string, SVGFilterElement>;
  layerBlurTargetsByFilterId: Map<string, SVGFEGaussianBlurElement>;
  boneOverlay: SVGGElement | null;
}

const domCacheBySvg = new WeakMap<SVGSVGElement, CanvasAnimationDomCache>();

function createDomCache(svg: SVGSVGElement): CanvasAnimationDomCache {
  const cache: CanvasAnimationDomCache = {
    dirty: true,
    nodeWrappers: new Map(),
    maskBaseWrappersById: new Map(),
    componentNodeWrappers: new Map(),
    baseComponentNodesByPath: new Map(),
    componentNodeMapsByPath: new Map(),
    componentBaseFrames: null,
    componentBaseSignature: null,
    ancestorTransformGroups: [],
    ancestorRuntimeGroupsByPath: new Map(),
    boneTargets: new Map(),
    boneConnectors: new Map(),
    baseDocument: null,
    baseNodesById: new Map(),
    pathScratchByElement: new WeakMap(),
    nodeTargetsByWrapper: new WeakMap(),
    layerBlurFiltersById: new Map(),
    layerBlurTargetsByFilterId: new Map(),
    boneOverlay: null,
  };
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(() => { cache.dirty = true; });
    observer.observe(svg, { childList: true, subtree: true });
  }
  domCacheBySvg.set(svg, cache);
  return cache;
}

function getDomCache(svg: SVGSVGElement): CanvasAnimationDomCache {
  const existing = domCacheBySvg.get(svg);
  return existing ?? createDomCache(svg);
}

function refreshDomCache(svg: SVGSVGElement, cache: CanvasAnimationDomCache): void {
  if (!cache.dirty) return;
  cache.dirty = false;
  cache.nodeTargetsByWrapper = new WeakMap();
  cache.nodeWrappers.clear();
  cache.maskBaseWrappersById.clear();
  cache.componentNodeWrappers.clear();
  cache.boneTargets.clear();
  cache.boneConnectors.clear();
  cache.layerBlurFiltersById.clear();
  cache.layerBlurTargetsByFilterId.clear();

  svg.querySelectorAll<SVGFilterElement>('[data-folio-anim-layer-blur-filter="true"]').forEach((element) => {
    const filterId = element.getAttribute('data-folio-anim-layer-blur-filter-id');
    if (filterId) cache.layerBlurFiltersById.set(filterId, element);
  });
  svg.querySelectorAll<SVGFEGaussianBlurElement>('[data-folio-anim-layer-blur-target="true"]').forEach((element) => {
    const filterId = element.getAttribute('data-folio-anim-layer-blur-filter-id');
    if (filterId) cache.layerBlurTargetsByFilterId.set(filterId, element);
  });

  svg.querySelectorAll<SVGGElement>('[data-node-id]').forEach((element) => {
    const id = element.getAttribute('data-node-id');
    if (id) cache.nodeWrappers.set(id, element);
  });
  // DocumentMaskDefs contains a second SVG subtree for each mask base. It is
  // not Preact-rendered during RAF; patch its transform in the same imperative
  // frame as the visible node so outside cut-outs never lag behind followers.
  svg.querySelectorAll<SVGGElement>('[data-mask-base-id]').forEach((element) => {
    const id = element.getAttribute('data-mask-base-id');
    if (!id) return;
    const targets = cache.maskBaseWrappersById.get(id) ?? [];
    targets.push(element);
    cache.maskBaseWrappersById.set(id, targets);
  });
  svg.querySelectorAll<SVGGElement>('[data-folio-instance-path][data-folio-instance-node-id]').forEach((element) => {
    const instancePath = element.getAttribute('data-folio-instance-path');
    const nodeId = element.getAttribute('data-folio-instance-node-id');
    if (instancePath && nodeId) {
      cache.componentNodeWrappers.set(`${instancePath}\\0${nodeId}`, element);
    }
  });
  cache.ancestorTransformGroups = Array.from(
    svg.querySelectorAll<SVGGElement>('[data-folio-ancestor-transform-id]'),
  );
  cache.ancestorRuntimeGroupsByPath.clear();
  for (const group of cache.ancestorTransformGroups) {
    if (group.getAttribute('data-folio-ancestor-transform-part') !== 'runtime') continue;
    const nodeId = group.getAttribute('data-folio-ancestor-transform-local-id')
      ?? group.getAttribute('data-folio-ancestor-transform-id');
    if (!nodeId) continue;
    const instancePath = group.getAttribute('data-folio-instance-path') ?? '';
    let groupsByNodeId = cache.ancestorRuntimeGroupsByPath.get(instancePath);
    if (!groupsByNodeId) {
      groupsByNodeId = new Map();
      cache.ancestorRuntimeGroupsByPath.set(instancePath, groupsByNodeId);
    }
    let groups = groupsByNodeId.get(nodeId);
    if (!groups) {
      groups = [];
      groupsByNodeId.set(nodeId, groups);
    }
    groups.push(group);
  }
  cache.boneOverlay = svg.querySelector<SVGGElement>('.canvas-bone-rig-overlay');

  cache.boneOverlay?.querySelectorAll<SVGElement>('[data-rig-id][data-bone-id]').forEach((element) => {
    const rigId = element.getAttribute('data-rig-id');
    const boneId = element.getAttribute('data-bone-id');
    if (!rigId || !boneId) return;
    let byBone = cache.boneTargets.get(rigId);
    if (!byBone) {
      byBone = new Map();
      cache.boneTargets.set(rigId, byBone);
    }
    let targets = byBone.get(boneId);
    if (!targets) {
      targets = {};
      byBone.set(boneId, targets);
    }
    if (element.matches('[data-bone-body="true"]')) targets.polygon = element as SVGPolygonElement;
    else if (element.matches('[data-folio-bone-spine="true"]')) targets.spine = element as SVGLineElement;
    else if (element.matches('[data-folio-bone-head="true"]')) targets.head = element as SVGGElement;
    else if (element.matches('[data-folio-bone-tail="true"]')) targets.tail = element as SVGGElement;
    else if (element.matches('[data-folio-bone-rotate="true"]')) {
      targets.rotateLine = element.querySelector('line') ?? undefined;
      targets.rotateKnob = element.querySelector<SVGCircleElement>('.canvas-bone-rotate-knob') ?? undefined;
    } else if (element.matches('[data-folio-bone-label="true"]')) {
      targets.label = element as SVGGElement;
      targets.labelText = element.querySelector<SVGTextElement>('text') ?? undefined;
    }
  });

  cache.boneOverlay?.querySelectorAll<SVGLineElement>('[data-folio-bone-connector][data-rig-id]').forEach((line) => {
    const rigId = line.getAttribute('data-rig-id');
    const boneId = line.getAttribute('data-folio-bone-connector');
    if (rigId && boneId) cache.boneConnectors.set(`${rigId}\\0${boneId}`, line);
  });
}

function setAttributeIfChanged(element: Element, name: string, value: string | null): void {
  if (value === null) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function getGeometryAdjustment(base: DesignNode, next: DesignNode): string | undefined {
  const scaleX = Math.abs(base.width) > 1e-5 ? next.width / base.width : 1;
  const scaleY = Math.abs(base.height) > 1e-5 ? next.height / base.height : 1;
  const translateX = next.x - base.x * scaleX;
  const translateY = next.y - base.y * scaleY;
  if (
    Math.abs(scaleX - 1) < 1e-5 &&
    Math.abs(scaleY - 1) < 1e-5 &&
    Math.abs(translateX) < 1e-5 &&
    Math.abs(translateY) < 1e-5
  ) return undefined;
  return `matrix(${formatNumber(scaleX)} 0 0 ${formatNumber(scaleY)} ${formatNumber(translateX)} ${formatNumber(translateY)})`;
}

function isSimplePathGeometryUpdate(base: DesignNode, next: DesignNode): base is PathNode {
  if (base.type !== 'path' || next.type !== 'path' || base.style !== next.style) return false;
  const style = next.style;
  if (style.arrowStart || style.arrowEnd) return false;
  if (style.strokeAlign !== undefined && style.strokeAlign !== 'center') return false;
  if (
    Math.abs(style.trimStart ?? 0) > 0.001 ||
    Math.abs((style.trimEnd ?? 100) - 100) > 0.001 ||
    Math.abs(style.trimOffset ?? 0) > 0.001
  ) return false;
  if ((style.fills?.length ?? 0) > 1) return false;
  if (style.fills?.some((paint) => paint.type === 'image' || paint.type === 'video')) return false;
  return true;
}

function getNodeDomTargets(
  cache: CanvasAnimationDomCache,
  wrapper: SVGGElement,
): CanvasNodeDomTargets {
  const cached = cache.nodeTargetsByWrapper.get(wrapper);
  if (cached) return cached;
  const visual = wrapper.classList.contains('canvas-node')
    ? wrapper
    : wrapper.querySelector<SVGGElement>(':scope > .canvas-node')
      ?? wrapper.querySelector<SVGGElement>('.canvas-node');
  const targets: CanvasNodeDomTargets = {
    visual,
    mainPaths: Array.from(wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-main-geometry="true"]')),
    hitPaths: Array.from(wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-hit-geometry="true"]')),
    fillTargets: Array.from(wrapper.querySelectorAll<SVGElement>('[data-folio-anim-fill-target="true"]')),
    strokeTargets: Array.from(wrapper.querySelectorAll<SVGElement>('[data-folio-anim-stroke-target="true"]')),
    radiusTargets: Array.from(wrapper.querySelectorAll<SVGRectElement>('[data-folio-anim-radius-target="true"]')),
    hasPatchedTransform: false,
    hasPatchedOpacity: false,
    hasPatchedStyles: false,
    hasPatchedEffects: false,
  };
  cache.nodeTargetsByWrapper.set(wrapper, targets);
  return targets;
}

function updatePathTargets(
  cache: CanvasAnimationDomCache,
  wrapper: SVGGElement,
  node: PathNode,
): void {
  const targets = getNodeDomTargets(cache, wrapper);
  const updatePath = (element: SVGPathElement) => {
    let scratch = cache.pathScratchByElement.get(element);
    if (!scratch) {
      scratch = createPathPointsSvgSerializationScratch();
      cache.pathScratchByElement.set(element, scratch);
    }
    const pathD = serializePathPointsToSvgDCompactWithScratch(
      node.points,
      node.closed,
      node.subpaths,
      scratch,
    );
    setAttributeIfChanged(element, 'd', pathD);
  };
  for (const path of targets.mainPaths) updatePath(path);
  for (const path of targets.hitPaths) updatePath(path);
}

function updateAncestorTransforms(
  cache: CanvasAnimationDomCache,
  evaluatedNodesById: ReadonlyMap<string, DesignNode>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
  instancePath?: string,
): void {
  for (const group of cache.ancestorTransformGroups) {
    const groupInstancePath = group.getAttribute('data-folio-instance-path') ?? undefined;
    if (groupInstancePath !== instancePath) continue;
    const nodeId = group.getAttribute('data-folio-ancestor-transform-local-id')
      ?? group.getAttribute('data-folio-ancestor-transform-id');
    const part = group.getAttribute('data-folio-ancestor-transform-part');
    if (!nodeId || !part) continue;
    const node = evaluatedNodesById.get(nodeId);
    if (!node) continue;
    let transform: string | undefined;
    if (part === 'runtime') {
      transform = resolveNodeRuntimeSvgTransform(node, nodeOverrides, overrideIdPrefix);
    } else if (part === 'tilt' && node.type === 'group' && node.surface3d) {
      transform = computeCanvasTiltTransformProps(
        node.surface3d,
        node.x + node.width / 2,
        node.y + node.height / 2,
      )?.svgTransform;
    }
    setAttributeIfChanged(group, 'transform', transform ?? null);
  }
}

function updateAncestorRuntimeTransformForNode(
  cache: CanvasAnimationDomCache,
  nodeId: string,
  node: DesignNode,
  nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>> | undefined,
  overrideIdPrefix = '',
  instancePath?: string,
): void {
  const groups = cache.ancestorRuntimeGroupsByPath.get(instancePath ?? '')?.get(nodeId);
  if (!groups) return;
  const transform = resolveNodeRuntimeSvgTransform(node, nodeOverrides, overrideIdPrefix);
  for (const group of groups) {
    setAttributeIfChanged(group, 'transform', transform ?? null);
  }
}

function updateNodeStyleTargets(
  cache: CanvasAnimationDomCache,
  wrapper: SVGGElement,
  node: DesignNode,
  override?: PrototypeNodeOverride,
): void {
  if (!('style' in node)) return;
  const style = node.style as unknown as Record<string, unknown>;
  const targets = getNodeDomTargets(cache, wrapper);
  const fill = typeof override?.fill === 'string' ? override.fill : style.fill;
  const stroke = typeof override?.stroke === 'string' ? override.stroke : style.stroke;
  if (typeof fill === 'string') {
    for (const target of targets.fillTargets) setAttributeIfChanged(target, 'fill', fill);
  }
  if (typeof stroke === 'string') {
    for (const target of targets.strokeTargets) setAttributeIfChanged(target, 'stroke', stroke);
  }
  if (typeof style.strokeWidth === 'number' && Number.isFinite(style.strokeWidth)) {
    const width = formatNumber(style.strokeWidth);
    for (const target of targets.strokeTargets) setAttributeIfChanged(target, 'stroke-width', width);
  }
  if (typeof style.radius === 'number' && Number.isFinite(style.radius)) {
    const radius = formatNumber(Math.max(0, style.radius));
    for (const target of targets.radiusTargets) setAttributeIfChanged(target, 'rx', radius);
  }
}

function updateNodeLayerBlurTargets(
  cache: CanvasAnimationDomCache,
  visual: SVGGElement,
  node: DesignNode,
): void {
  const filterId = visual.getAttribute('data-folio-anim-filter-id');
  if (!filterId) return;
  const filter = cache.layerBlurFiltersById.get(filterId);
  const blurTarget = cache.layerBlurTargetsByFilterId.get(filterId);
  if (!filter || !blurTarget) return;

  const layerBlur = getVisibleEffects(node).find((effect) => effect.type === 'layer-blur');
  const radius = layerBlur?.type === 'layer-blur'
    ? Math.max(0, layerBlur.radius)
    : 0;
  const region = computeSvgFilterRegion(node);

  // Keep both the primitive and its filter region in sync. The initial region
  // is based on the authored pose and would otherwise clip larger animated blur.
  setAttributeIfChanged(blurTarget, 'stdDeviation', formatNumber(radius / 2));
  setAttributeIfChanged(filter, 'x', formatNumber(region.x));
  setAttributeIfChanged(filter, 'y', formatNumber(region.y));
  setAttributeIfChanged(filter, 'width', formatNumber(region.width));
  setAttributeIfChanged(filter, 'height', formatNumber(region.height));
}

function updateNodeFrame(
  cache: CanvasAnimationDomCache,
  wrapper: SVGGElement,
  baseNode: DesignNode,
  nextNode: DesignNode,
  evaluatedNodesById: ReadonlyMap<string, DesignNode>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
): void {
  if (baseNode.type !== nextNode.type) return;
  const runtimeOverride = nodeOverrides?.[`${overrideIdPrefix}${baseNode.id}`];
  const effectiveNextNode = runtimeOverride
    ? applyPrototypeOverrideToNode(nextNode, runtimeOverride)
    : nextNode;
  const targets = getNodeDomTargets(cache, wrapper);
  if (baseNode === effectiveNextNode && !runtimeOverride && !targets.hasPatchedEffects) return;
  const visual = targets.visual;
  if (!visual) return;

  const geometryOverrideChanged = runtimeOverride?.x !== undefined ||
    runtimeOverride?.y !== undefined ||
    runtimeOverride?.width !== undefined ||
    runtimeOverride?.height !== undefined;
  const nodeGeometryChanged = baseNode !== nextNode || geometryOverrideChanged;
  const transformOverrideChanged =
    runtimeOverride?.transform !== undefined ||
    runtimeOverride?.transformChannels !== undefined ||
    runtimeOverride?.transformOrigin !== undefined;
  const shouldUpdateTransform =
    nodeGeometryChanged ||
    transformOverrideChanged ||
    targets.hasPatchedTransform;

  // Numeric follower bounds are canonical node geometry overrides. Apply them
  // through the same matrix path as authored geometry changes, but keep the
  // frame imperative: no per-frame Preact render or VDOM reconciliation.
  if (shouldUpdateTransform) {
    const tilt = effectiveNextNode.surface3d
      ? computeCanvasTiltTransformProps(
          effectiveNextNode.surface3d,
          effectiveNextNode.x + effectiveNextNode.width / 2,
          effectiveNextNode.y + effectiveNextNode.height / 2,
        )?.svgTransform
      : undefined;
    const effective = resolveNodeEffectiveSvgTransform(
      effectiveNextNode,
      nodeOverrides,
      overrideIdPrefix,
      evaluatedNodesById,
    ).svgTransform;
    const geometryAdjustment = getGeometryAdjustment(baseNode, effectiveNextNode);
    let transform = tilt ?? '';
    if (effective) transform = transform ? `${transform} ${effective}` : effective;
    if (geometryAdjustment) transform = transform ? `${transform} ${geometryAdjustment}` : geometryAdjustment;
    setAttributeIfChanged(visual, 'transform', transform || null);
    targets.hasPatchedTransform = nodeGeometryChanged || transformOverrideChanged;

    const maskTransform = [effective, geometryAdjustment].filter(Boolean).join(' ') || null;
    const scopedNodeId = `${overrideIdPrefix}${baseNode.id}`;
    const maskBaseWrappers = cache.maskBaseWrappersById.get(scopedNodeId) ?? [];
    for (const maskBase of maskBaseWrappers) {
      setAttributeIfChanged(maskBase, 'transform', maskTransform);
    }
  }

  const opacityOverrideChanged = typeof runtimeOverride?.opacity === 'number';
  if (
    nodeGeometryChanged && nextNode.opacity !== baseNode.opacity ||
    opacityOverrideChanged ||
    targets.hasPatchedOpacity
  ) {
    const effectiveOpacity = opacityOverrideChanged
      ? runtimeOverride.opacity
      : nextNode.opacity;
    setAttributeIfChanged(
      visual,
      'opacity',
      Number.isFinite(effectiveOpacity) ? String(effectiveOpacity) : null,
    );
    targets.hasPatchedOpacity = nodeGeometryChanged && nextNode.opacity !== baseNode.opacity
      ? true
      : opacityOverrideChanged;
  }

  const baseStyle = 'style' in baseNode ? baseNode.style : undefined;
  const nextStyle = 'style' in nextNode ? nextNode.style : undefined;
  const styleObjectChanged = baseStyle !== nextStyle;
  const styleOverrideChanged =
    typeof runtimeOverride?.fill === 'string' ||
    typeof runtimeOverride?.stroke === 'string' ||
    runtimeOverride?.style !== undefined;
  if (styleObjectChanged || styleOverrideChanged || targets.hasPatchedStyles) {
    updateNodeStyleTargets(cache, wrapper, effectiveNextNode, runtimeOverride);
    targets.hasPatchedStyles = styleObjectChanged || styleOverrideChanged;
  }
  // Mask base copies are a separate SVG subtree. Mirror corner radius whenever
  // the effective style changes, even when follower x/y/width/height remain fixed.
  if (styleObjectChanged || runtimeOverride?.style !== undefined) {
    if (effectiveNextNode.type === 'rect' || effectiveNextNode.type === 'frame' ||
        effectiveNextNode.type === 'ellipse') {
      const radius = effectiveNextNode.style.radius;
      const scopedNodeId = `${overrideIdPrefix}${baseNode.id}`;
      for (const maskBase of cache.maskBaseWrappersById.get(scopedNodeId) ?? []) {
        const radiusTargets = maskBase.querySelectorAll<SVGElement>(
          '[data-folio-anim-radius-target="true"]',
        );
        radiusTargets.forEach((target) => setAttributeIfChanged(
          target,
          'rx',
          typeof radius === 'number' && radius > 0 ? String(radius) : null,
        ));
      }
    }
  }

  const effectsChanged = baseNode.effects !== effectiveNextNode.effects;
  if (effectsChanged || targets.hasPatchedEffects) {
    updateNodeLayerBlurTargets(cache, visual, effectiveNextNode);
    targets.hasPatchedEffects = effectsChanged;
  }

  if (
    baseNode.type === 'path' &&
    effectiveNextNode.type === 'path' &&
    isSimplePathGeometryUpdate(baseNode, effectiveNextNode) &&
    (baseNode.points !== effectiveNextNode.points ||
      baseNode.subpaths !== effectiveNextNode.subpaths ||
      baseNode.closed !== effectiveNextNode.closed)
  ) {
    updatePathTargets(cache, wrapper, effectiveNextNode);
  }
}

function computeBonePolygonPoints(
  head: { x: number; y: number },
  tail: { x: number; y: number },
  invZoom: number,
): string {
  const dx = tail.x - head.x;
  const dy = tail.y - head.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.5) {
    const radius = 4 * invZoom;
    return `${head.x - radius},${head.y} ${head.x},${head.y - radius} ${head.x + radius},${head.y} ${head.x},${head.y + radius}`;
  }
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;
  const collar = Math.min(length * 0.24, Math.max(8 * invZoom, length * 0.16));
  const halfWidth = Math.min(Math.max(4.5 * invZoom, length * 0.085), 11 * invZoom);
  const centerX = head.x + ux * collar;
  const centerY = head.y + uy * collar;
  return `${head.x.toFixed(2)},${head.y.toFixed(2)} ${(centerX + nx * halfWidth).toFixed(2)},${(centerY + ny * halfWidth).toFixed(2)} ${tail.x.toFixed(2)},${tail.y.toFixed(2)} ${(centerX - nx * halfWidth).toFixed(2)},${(centerY - ny * halfWidth).toFixed(2)}`;
}

function updateRigFrame(
  cache: CanvasAnimationDomCache,
  document: FolioDocument,
  rigs: DocumentRigsEvaluationResult | null,
): void {
  if (!rigs || !cache.boneOverlay) return;
  const invZoom = Math.max(0.001, Number(cache.boneOverlay.getAttribute('data-folio-inv-zoom') ?? 1));
  const rigById = new Map((document.rigs ?? []).map((rig) => [rig.id, rig]));
  for (const result of rigs.results) {
    const rig = rigById.get(result.rigId);
    const byBone = cache.boneTargets.get(result.rigId);
    if (!rig || !byBone) continue;
    for (const bone of rig.bones) {
      const evaluated = result.bonesById[bone.id];
      const targets = byBone.get(bone.id);
      if (!evaluated || !targets) continue;
      const head = { x: evaluated.headX, y: evaluated.headY };
      const tail = { x: evaluated.tailX, y: evaluated.tailY };
      if (targets.polygon) {
        setAttributeIfChanged(targets.polygon, 'points', computeBonePolygonPoints(head, tail, invZoom));
      }
      if (targets.spine) {
        setAttributeIfChanged(targets.spine, 'x1', formatNumber(head.x));
        setAttributeIfChanged(targets.spine, 'y1', formatNumber(head.y));
        setAttributeIfChanged(targets.spine, 'x2', formatNumber(tail.x));
        setAttributeIfChanged(targets.spine, 'y2', formatNumber(tail.y));
      }
      if (targets.head) {
        setAttributeIfChanged(targets.head, 'transform', `translate(${formatNumber(head.x)}, ${formatNumber(head.y)})`);
      }
      if (targets.tail) {
        setAttributeIfChanged(targets.tail, 'transform', `translate(${formatNumber(tail.x)}, ${formatNumber(tail.y)})`);
      }
      if (targets.rotateLine || targets.rotateKnob) {
        const angle = (evaluated.worldRotationDeg * Math.PI) / 180;
        const offset = 14 * invZoom;
        const handleX = tail.x + Math.cos(angle) * offset;
        const handleY = tail.y + Math.sin(angle) * offset;
        if (targets.rotateLine) {
          setAttributeIfChanged(targets.rotateLine, 'x1', formatNumber(tail.x));
          setAttributeIfChanged(targets.rotateLine, 'y1', formatNumber(tail.y));
          setAttributeIfChanged(targets.rotateLine, 'x2', formatNumber(handleX));
          setAttributeIfChanged(targets.rotateLine, 'y2', formatNumber(handleY));
        }
        if (targets.rotateKnob) {
          setAttributeIfChanged(targets.rotateKnob, 'cx', formatNumber(handleX));
          setAttributeIfChanged(targets.rotateKnob, 'cy', formatNumber(handleY));
        }
      }
      if (targets.label) {
        setAttributeIfChanged(
          targets.label,
          'transform',
          `translate(${formatNumber((head.x + tail.x) * 0.5)}, ${formatNumber(Math.min(head.y, tail.y) - 10 * invZoom)})`,
        );
        if (targets.labelText) {
          targets.labelText.textContent = `${bone.name} · ${Math.round(evaluated.effectiveLength)}px · ${Math.round(evaluated.worldRotationDeg)}°`;
        }
      }
      if (bone.parentBoneId) {
        const parent = result.bonesById[bone.parentBoneId];
        const connector = cache.boneConnectors.get(`${result.rigId}\\0${bone.id}`);
        if (parent && connector) {
          const ratio = bone.attachRatio ?? 1;
          setAttributeIfChanged(connector, 'x1', formatNumber(parent.headX + (parent.tailX - parent.headX) * ratio));
          setAttributeIfChanged(connector, 'y1', formatNumber(parent.headY + (parent.tailY - parent.headY) * ratio));
          setAttributeIfChanged(connector, 'x2', formatNumber(evaluated.headX));
          setAttributeIfChanged(connector, 'y2', formatNumber(evaluated.headY));
        }
      }
    }
  }
}

export async function applyCanvasAnimationFrameToSvg(
  svg: SVGSVGElement | null,
  baseDocument: FolioDocument,
  frame: CanvasAnimationFrame,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  components: readonly ComponentDefinition[] = [],
  tokens?: DesignTokenCollection,
  instanceRigPosesByPath?: Readonly<Record<string, Readonly<DocumentRigPoseInput>>>,
): Promise<void> {
  if (!svg || frame.document.id !== baseDocument.id) return;
  const effectiveInstanceRigPosesByPath = frame.instanceRigPosesByPath
    ? { ...(instanceRigPosesByPath ?? {}), ...frame.instanceRigPosesByPath }
    : instanceRigPosesByPath;
  const framePatchSequence = (framePatchSequenceBySvg.get(svg) ?? 0) + 1;
  framePatchSequenceBySvg.set(svg, framePatchSequence);
  const frameNodeOverrides = frame.nodeOverrides ?? nodeOverrides;
  const cache = getDomCache(svg);
  refreshDomCache(svg, cache);
  if (cache.baseDocument !== baseDocument) {
    cache.baseDocument = baseDocument;
    cache.baseNodesById = new Map(baseDocument.nodes.map((node) => [node.id, node]));
    cache.baseComponentNodesByPath.clear();
    cache.componentBaseSignature = null;
  }
  const isGpuHybrid = svg.getAttribute('data-renderer') === 'gpu-hybrid';
  if (!isGpuHybrid) {
    // At the base pose, Node Logic only changes its overridden targets. Avoid
    // walking every page node on every RAF tick; animated scene frames retain
    // the complete evaluator below.
    let hasNodeLogicOverrides = false;
    if (frameNodeOverrides) {
      for (const nodeId in frameNodeOverrides) {
        if (Object.prototype.hasOwnProperty.call(frameNodeOverrides, nodeId)) {
          hasNodeLogicOverrides = true;
          break;
        }
      }
    }
    const useSparseNodeLogicFrame =
      frame.nodeLogicActive === true &&
      frame.animationTimeMs === 0 &&
      frame.document === baseDocument &&
      hasNodeLogicOverrides;

    const evaluatedNodesById = frame.document === baseDocument
      ? cache.baseNodesById
      : new Map(frame.document.nodes.map((node) => [node.id, node]));

    if (useSparseNodeLogicFrame && frameNodeOverrides) {
      for (const nodeId in frameNodeOverrides) {
        if (!Object.prototype.hasOwnProperty.call(frameNodeOverrides, nodeId)) continue;
        const baseNode = cache.baseNodesById.get(nodeId);
        const wrapper = cache.nodeWrappers.get(nodeId);
        if (!baseNode || !wrapper) continue;
        updateAncestorRuntimeTransformForNode(
          cache,
          nodeId,
          baseNode,
          frameNodeOverrides,
        );
        updateNodeFrame(
          cache,
          wrapper,
          baseNode,
          baseNode,
          evaluatedNodesById,
          frameNodeOverrides,
        );
      }
    } else {
      updateAncestorTransforms(cache, evaluatedNodesById, frameNodeOverrides);
      for (const [nodeId, nextNode] of evaluatedNodesById) {
        const baseNode = cache.baseNodesById.get(nodeId);
        const wrapper = cache.nodeWrappers.get(nodeId);
        if (!baseNode || !wrapper) continue;
        updateNodeFrame(cache, wrapper, baseNode, nextNode, evaluatedNodesById, frameNodeOverrides);
      }
    }

    if (
      frame.animationTimeMs !== undefined &&
      components.length > 0 &&
      componentTreeHasAnimatedWorkload(baseDocument.nodes, components)
    ) {
      const componentAnimationFrames = await loadComponentAnimationFrames();
      if (framePatchSequenceBySvg.get(svg) !== framePatchSequence) {
        updateRigFrame(cache, frame.document, frame.rigs);
        return;
      }
      const signature = cache.componentBaseSignature;
      if (
        !signature ||
        signature.document !== baseDocument ||
        signature.components !== components ||
        signature.tokens !== tokens ||
        signature.nodeOverrides !== frameNodeOverrides ||
        signature.instanceRigPosesByPath !== effectiveInstanceRigPosesByPath
      ) {
        cache.baseComponentNodesByPath.clear();
        cache.componentNodeMapsByPath.clear();
        cache.componentBaseFrames = null;
        cache.componentBaseSignature = {
          document: baseDocument,
          components,
          tokens,
          nodeOverrides: frameNodeOverrides,
          instanceRigPosesByPath,
        };
      }

      let componentFrames: readonly CanvasComponentAnimationFrameTarget[];
      if (frame.animationTimeMs === 0 && cache.componentBaseFrames) {
        componentFrames = cache.componentBaseFrames;
      } else {
        componentFrames = await componentAnimationFrames.evaluateCanvasComponentAnimationFrames({
          document: baseDocument,
          components,
          timeMs: frame.animationTimeMs,
          tokens,
          nodeOverrides: frameNodeOverrides,
          instanceRigPosesByPath: effectiveInstanceRigPosesByPath,
          baseNodesByPath: cache.baseComponentNodesByPath,
          includeOffCanvasNodes: true,
        });
        if (frame.animationTimeMs === 0) {
          cache.componentBaseFrames = componentFrames;
        }
      }

      for (const componentFrame of componentFrames) {
        const prefix = `${componentFrame.instancePath}__`;
        let nodeMaps = cache.componentNodeMapsByPath.get(componentFrame.instancePath);
        if (!nodeMaps) {
          nodeMaps = {
            baseNodesById: new Map(),
            evaluatedNodesById: new Map(),
            baseNodes: null,
            evaluatedNodes: null,
          };
          cache.componentNodeMapsByPath.set(componentFrame.instancePath, nodeMaps);
        }
        const baseNodesById = nodeMaps.baseNodesById;
        const nextNodesById = nodeMaps.evaluatedNodesById;
        if (nodeMaps.baseNodes !== componentFrame.baseNodes) {
          baseNodesById.clear();
          for (const node of componentFrame.baseNodes) baseNodesById.set(node.id, node);
          nodeMaps.baseNodes = componentFrame.baseNodes;
        }
        if (nodeMaps.evaluatedNodes !== componentFrame.nodes) {
          nextNodesById.clear();
          for (const node of componentFrame.nodes) nextNodesById.set(node.id, node);
          nodeMaps.evaluatedNodes = componentFrame.nodes;
        }

        if (useSparseNodeLogicFrame && frameNodeOverrides) {
          for (const targetKey in frameNodeOverrides) {
            if (!Object.prototype.hasOwnProperty.call(frameNodeOverrides, targetKey)) continue;
            if (!targetKey.startsWith(prefix)) continue;
            const nodeId = targetKey.slice(prefix.length);
            const baseNode = baseNodesById.get(nodeId);
            const wrapper = cache.componentNodeWrappers.get(`${componentFrame.instancePath}\\0${nodeId}`);
            if (!baseNode || !wrapper) continue;
            updateAncestorRuntimeTransformForNode(
              cache,
              nodeId,
              baseNode,
              frameNodeOverrides,
              prefix,
              componentFrame.instancePath,
            );
            updateNodeFrame(
              cache,
              wrapper,
              baseNode,
              baseNode,
              nextNodesById,
              frameNodeOverrides,
              prefix,
            );
          }
        } else {
          updateAncestorTransforms(
            cache,
            nextNodesById,
            frameNodeOverrides,
            prefix,
            componentFrame.instancePath,
          );
          for (const [nodeId, nextNode] of nextNodesById) {
            const baseNode = baseNodesById.get(nodeId);
            const wrapper = cache.componentNodeWrappers.get(`${componentFrame.instancePath}\\0${nodeId}`);
            if (!baseNode || !wrapper) continue;
            updateNodeFrame(
              cache,
              wrapper,
              baseNode,
              nextNode,
              nextNodesById,
              frameNodeOverrides,
              prefix,
            );
          }
        }
      }
    }
  }

  // Rig handles/labels are editor overlays in both rendering modes.
  updateRigFrame(cache, frame.document, frame.rigs);
}
