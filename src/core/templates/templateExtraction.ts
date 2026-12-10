import { collectNodeMediaFillAssetIds } from '../document/mediaFill';
import { extractPrimaryFontFamily, getProjectCustomFontEntries } from '../document/fonts';
import { expandSelectedLayerIds } from '../document/layers';
import { sanitizeLogicGraphNetworkSecrets } from '../document/networkSecrets';
import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  ComponentDefinition,
  DesignNode,
  FolioDocument,
  FolioPage,
  FolioProject,
  LogicGraph,
  RigDefinition,
} from '../document/types';
import {
  createTemplatePackage,
  deriveTemplateManifest,
  type TemplateKind,
  type TemplateOwnerType,
  type TemplatePackageContent,
  type TemplatePackageCreateOptions,
  type TemplatePackageManifest,
  type TemplatePackageMetadata,
  type TemplatePackageRecord,
} from './templatePackage';

export interface TemplateExtractionResult {
  /** Suggested default primary kind based on the extractor used. */
  readonly suggestedKind: TemplateKind;
  /** Extracted editable native FOLIO content (deep-cloned and detached from source). */
  readonly content: TemplatePackageContent;
  /** Derived content manifest matching `content` exactly. */
  readonly manifest: TemplatePackageManifest;
}

export interface ExtractPageTemplateOptions {
  /** Single page ID to extract. Defaults to `project.activePageId` when `pageIds` is omitted. */
  readonly pageId?: string;
  /** Multiple page IDs to extract. Takes precedence over `pageId` when provided. */
  readonly pageIds?: readonly string[];
  /** Include transitive ComponentDefinitions referenced by page instances (default: true). */
  readonly includeComponents?: boolean;
  /** Include page-scoped AnimationClips (default: true). */
  readonly includeAnimations?: boolean;
  /** Include page-scoped AnimationStateMachines and their clip dependencies (default: true). */
  readonly includeStateMachines?: boolean;
  /** Preserve `page.document.rigs` on extracted pages (default: true). */
  readonly includeRigs?: boolean;
  /** Include page-scoped, referenced component-scoped, and matching project-scoped LogicGraphs (default: true). */
  readonly includeLogicGraphs?: boolean;
  /** Include all project-scoped LogicGraphs even if they do not reference nodes on the page (default: false). */
  readonly includeProjectLogicGraphs?: boolean;
  /** Include referenced image and custom font AssetReferences (default: true). */
  readonly includeAssets?: boolean;
}

export interface ExtractComponentTemplateOptions {
  /** Single component ID to extract. */
  readonly componentId?: string;
  /** Multiple component IDs to extract. Takes precedence over `componentId` when provided. */
  readonly componentIds?: readonly string[];
  /** Include transitive nested ComponentDefinitions referenced inside extracted components (default: true). */
  readonly includeNestedComponents?: boolean;
  /** Preserve embedded `component.animations` (default: true). */
  readonly includeAnimations?: boolean;
  /** Preserve embedded `component.stateMachines` (default: true). */
  readonly includeStateMachines?: boolean;
  /** Preserve embedded `component.document.rigs` (default: true). */
  readonly includeRigs?: boolean;
  /** Include component-scoped LogicGraphs for extracted components (default: true). */
  readonly includeLogicGraphs?: boolean;
  /** Include referenced image and custom font AssetReferences (default: true). */
  readonly includeAssets?: boolean;
}

export interface ExtractNodeSelectionTemplateOptions {
  /** Selected canvas node IDs to extract. Required and must be non-empty. */
  readonly nodeIds: readonly string[];
  /** Source page ID (defaults to `project.activePageId` when `componentId` is omitted). */
  readonly pageId?: string;
  /** Optional source Component Master ID when extracting nodes from a Component Canvas. */
  readonly componentId?: string;
  /** Automatically include descendants of selected Groups, Frames, and Shape Containers (default: true). */
  readonly includeDescendants?: boolean;
  /** Automatically include clipping-mask base layers referenced by selected nodes (default: true). */
  readonly includeClippingMaskBases?: boolean;
  /** Include transitive ComponentDefinitions referenced by selected Component Instances (default: true). */
  readonly includeReferencedComponents?: boolean;
  /** Include AnimationClips targeting extracted nodes, scoped to extracted tracks/rigs (default: true). */
  readonly includeRelatedAnimations?: boolean;
  /** Include AnimationStateMachines referencing included AnimationClips (default: true). */
  readonly includeRelatedStateMachines?: boolean;
  /** Include RigDefinitions whose bindings target extracted nodes or clips' bone tracks (default: true). */
  readonly includeRelatedRigs?: boolean;
  /** Include LogicGraphs referencing extracted nodes, components, clips, or state machines (default: true). */
  readonly includeRelatedLogicGraphs?: boolean;
  /** Include referenced image and custom font AssetReferences (default: true). */
  readonly includeAssets?: boolean;
}

export type AnimationExtractionSource =
  | { readonly scope: 'page'; readonly pageId?: string }
  | { readonly scope: 'component'; readonly componentId: string };

export interface ExtractAnimationTemplateOptions {
  /** Where to extract animations, state machines, and rigs from (defaults to active page). */
  readonly source?: AnimationExtractionSource;
  /** Explicit AnimationClip IDs to extract. */
  readonly animationIds?: readonly string[];
  /** Explicit AnimationStateMachine IDs to extract. */
  readonly stateMachineIds?: readonly string[];
  /** Explicit RigDefinition IDs to extract. */
  readonly rigIds?: readonly string[];
  /** Automatically include AnimationClips referenced by selected State Machines (default: true). */
  readonly includeReferencedClips?: boolean;
  /** Automatically include RigDefinitions referenced by extracted clips' `boneTracks` (default: true). */
  readonly includeReferencedRigs?: boolean;
}

export interface BundleNodeSelectionInput {
  readonly pageId?: string;
  readonly componentId?: string;
  readonly nodeIds: readonly string[];
  readonly includeDescendants?: boolean;
  readonly includeClippingMaskBases?: boolean;
}

export interface ExtractBundleTemplateOptions {
  readonly pageIds?: readonly string[];
  readonly componentIds?: readonly string[];
  readonly nodeSelections?: readonly BundleNodeSelectionInput[];
  readonly animationIds?: readonly string[];
  readonly stateMachineIds?: readonly string[];
  readonly rigIds?: readonly string[];
  readonly logicGraphIds?: readonly string[];
  readonly assetIds?: readonly string[];
  /** Automatically resolve transitive component, clip, rig, logic graph, and asset dependencies (default: true). */
  readonly includeDependencies?: boolean;
}

export interface CreateTemplatePackageFromExtractionOptions extends TemplatePackageCreateOptions {
  readonly ownerType: TemplateOwnerType;
  /**
   * Author metadata. When `kind` is provided, the author's chosen primary kind is
   * strictly preserved even when secondary content (animations, state machines, rigs,
   * logic graphs, assets) is also present. Defaults to `extraction.suggestedKind` if omitted.
   */
  readonly metadata: Omit<TemplatePackageMetadata, 'kind'> & { readonly kind?: TemplateKind };
}

function normalizeIdList(ids: readonly string[] | undefined): string[] {
  if (!ids) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function dedupeById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function buildCleanContent(parts: {
  pages?: readonly FolioPage[];
  components?: readonly ComponentDefinition[];
  nodes?: readonly DesignNode[];
  logicGraphs?: readonly LogicGraph[];
  animations?: readonly AnimationClip[];
  stateMachines?: readonly AnimationStateMachine[];
  rigs?: readonly RigDefinition[];
  assets?: readonly AssetReference[];
}): TemplatePackageContent {
  const pages = parts.pages ? dedupeById(parts.pages) : [];
  const components = parts.components ? dedupeById(parts.components) : [];
  const nodes = parts.nodes ? dedupeById(parts.nodes) : [];
  const logicGraphs = parts.logicGraphs ? dedupeById(parts.logicGraphs) : [];
  const animations = parts.animations ? dedupeById(parts.animations) : [];
  const stateMachines = parts.stateMachines ? dedupeById(parts.stateMachines) : [];
  const rigs = parts.rigs ? dedupeById(parts.rigs) : [];
  const assets = parts.assets ? dedupeById(parts.assets) : [];

  return {
    ...(pages.length > 0 ? { pages } : {}),
    ...(components.length > 0 ? { components } : {}),
    ...(nodes.length > 0 ? { nodes } : {}),
    ...(logicGraphs.length > 0 ? { logicGraphs } : {}),
    ...(animations.length > 0 ? { animations } : {}),
    ...(stateMachines.length > 0 ? { stateMachines } : {}),
    ...(rigs.length > 0 ? { rigs } : {}),
    ...(assets.length > 0 ? { assets } : {}),
  };
}

function cloneSanitizedLogicGraph(graph: LogicGraph): LogicGraph {
  return sanitizeLogicGraphNetworkSecrets(structuredClone(graph));
}

function cloneComponentWithOptions(
  component: ComponentDefinition,
  options: {
    includeAnimations: boolean;
    includeStateMachines: boolean;
    includeRigs: boolean;
  },
): ComponentDefinition {
  const cloned = structuredClone(component);
  if (!options.includeAnimations) {
    delete cloned.animations;
  }
  if (!options.includeStateMachines) {
    delete cloned.stateMachines;
  }
  if (!options.includeRigs) {
    delete cloned.document.rigs;
  }
  return cloned;
}

function resolveTransitiveComponentsFromNodes(
  project: FolioProject,
  seedNodes: readonly DesignNode[],
  initialComponentIds: readonly string[] = [],
  cloneOpts: {
    includeAnimations: boolean;
    includeStateMachines: boolean;
    includeRigs: boolean;
  } = { includeAnimations: true, includeStateMachines: true, includeRigs: true },
): ComponentDefinition[] {
  const byId = new Map(project.components.map((component) => [component.id, component]));
  const orderedIds: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [];

  const enqueue = (componentId: string) => {
    if (!componentId || visited.has(componentId)) return;
    if (!byId.has(componentId)) return;
    visited.add(componentId);
    queue.push(componentId);
    orderedIds.push(componentId);
  };

  for (const id of initialComponentIds) {
    enqueue(id);
  }
  for (const node of seedNodes) {
    if (node.type === 'component-instance') {
      enqueue(node.componentId);
    }
  }

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const component = byId.get(currentId);
    if (!component) continue;
    for (const childNode of component.document.nodes) {
      if (childNode.type === 'component-instance') {
        enqueue(childNode.componentId);
      }
    }
  }

  return orderedIds
    .map((id) => byId.get(id))
    .filter((component): component is ComponentDefinition => Boolean(component))
    .map((component) => cloneComponentWithOptions(component, cloneOpts));
}

function collectReferencedAssets(
  project: FolioProject,
  nodesCollections: readonly (readonly DesignNode[])[],
  explicitAssetIds: readonly string[] = [],
): AssetReference[] {
  if (project.assets.length === 0) return [];
  const usedAssetIds = new Set<string>(explicitAssetIds);

  const customFontEntries = getProjectCustomFontEntries(project.assets);
  const customFontAssetIdByLowerFamily = new Map<string, string>();
  for (const entry of customFontEntries) {
    customFontAssetIdByLowerFamily.set(entry.family.toLowerCase(), entry.assetId);
  }

  for (const nodes of nodesCollections) {
    for (const node of nodes) {
      if (node.type === 'image' && typeof node.assetId === 'string' && node.assetId.length > 0) {
        usedAssetIds.add(node.assetId);
      } else if (node.type === 'text' && typeof node.style.fontFamily === 'string' && node.style.fontFamily.length > 0) {
        const primaryFamily = extractPrimaryFontFamily(node.style.fontFamily).toLowerCase();
        const fontAssetId = customFontAssetIdByLowerFamily.get(primaryFamily);
        if (fontAssetId) {
          usedAssetIds.add(fontAssetId);
        }
      }
      for (const fillAssetId of collectNodeMediaFillAssetIds(node)) {
        usedAssetIds.add(fillAssetId);
      }
    }
  }

  if (usedAssetIds.size === 0) return [];
  return project.assets
    .filter((asset) => usedAssetIds.has(asset.id))
    .map((asset) => structuredClone(asset));
}

function doesLogicGraphReferenceEntities(
  graph: LogicGraph,
  refs: {
    readonly nodeIds: ReadonlySet<string>;
    readonly componentIds: ReadonlySet<string>;
    readonly animationIds: ReadonlySet<string>;
    readonly stateMachineIds: ReadonlySet<string>;
  },
): boolean {
  for (const logicNode of graph.nodes) {
    const data = logicNode.data;
    if (!data || typeof data !== 'object') continue;
    const targetNodeId = data.targetNodeId;
    if (typeof targetNodeId === 'string' && refs.nodeIds.has(targetNodeId)) return true;
    const componentId = data.componentId;
    if (typeof componentId === 'string' && refs.componentIds.has(componentId)) return true;
    const animationId = data.animationId;
    if (typeof animationId === 'string' && refs.animationIds.has(animationId)) return true;
    const clipId = data.clipId;
    if (typeof clipId === 'string' && refs.animationIds.has(clipId)) return true;
    const stateMachineId = data.stateMachineId;
    if (typeof stateMachineId === 'string' && refs.stateMachineIds.has(stateMachineId)) return true;
  }
  return false;
}

function logicNodeHasExternalReference(
  data: Record<string, unknown> | undefined,
  refs: {
    readonly nodeIds: ReadonlySet<string>;
    readonly componentIds: ReadonlySet<string>;
    readonly animationIds: ReadonlySet<string>;
    readonly stateMachineIds: ReadonlySet<string>;
  },
): boolean {
  if (!data || typeof data !== 'object') return false;
  const targetNodeId = data.targetNodeId;
  if (
    typeof targetNodeId === 'string' &&
    targetNodeId.trim().length > 0 &&
    data.targetMode !== 'pipeline' &&
    !refs.nodeIds.has(targetNodeId)
  ) {
    return true;
  }
  const componentId = data.componentId;
  if (typeof componentId === 'string' && componentId.trim().length > 0 && !refs.componentIds.has(componentId)) {
    return true;
  }
  const animationId = data.animationId;
  if (typeof animationId === 'string' && animationId.trim().length > 0 && !refs.animationIds.has(animationId)) {
    return true;
  }
  const clipId = data.clipId;
  if (typeof clipId === 'string' && clipId.trim().length > 0 && !refs.animationIds.has(clipId)) {
    return true;
  }
  const stateMachineId = data.stateMachineId;
  if (
    typeof stateMachineId === 'string' &&
    stateMachineId.trim().length > 0 &&
    !refs.stateMachineIds.has(stateMachineId)
  ) {
    return true;
  }
  return false;
}

function logicNodeDirectlyReferencesIncluded(
  data: Record<string, unknown> | undefined,
  refs: {
    readonly nodeIds: ReadonlySet<string>;
    readonly componentIds: ReadonlySet<string>;
    readonly animationIds: ReadonlySet<string>;
    readonly stateMachineIds: ReadonlySet<string>;
  },
): boolean {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.targetNodeId === 'string' && refs.nodeIds.has(data.targetNodeId)) return true;
  if (typeof data.componentId === 'string' && refs.componentIds.has(data.componentId)) return true;
  if (typeof data.animationId === 'string' && refs.animationIds.has(data.animationId)) return true;
  if (typeof data.clipId === 'string' && refs.animationIds.has(data.clipId)) return true;
  if (typeof data.stateMachineId === 'string' && refs.stateMachineIds.has(data.stateMachineId)) return true;
  return false;
}

/**
 * Prunes a page/project-scoped LogicGraph down to the connected subgraph serving
 * extracted entities, stripping any logic nodes/wires/frames that reference
 * unselected external layers, components, animations, or state machines.
 */
function pruneLogicGraphToExtractedEntities(
  graph: LogicGraph,
  refs: {
    readonly nodeIds: ReadonlySet<string>;
    readonly componentIds: ReadonlySet<string>;
    readonly animationIds: ReadonlySet<string>;
    readonly stateMachineIds: ReadonlySet<string>;
  },
): LogicGraph | null {
  const cloned = cloneSanitizedLogicGraph(graph);
  const externalNodeIds = new Set<string>();
  const seedNodeIds: string[] = [];

  for (const node of cloned.nodes) {
    if (logicNodeHasExternalReference(node.data, refs)) {
      externalNodeIds.add(node.id);
      continue;
    }
    if (logicNodeDirectlyReferencesIncluded(node.data, refs)) {
      seedNodeIds.push(node.id);
    }
  }

  if (seedNodeIds.length === 0) return null;

  const adjacency = new Map<string, Set<string>>();
  for (const conn of cloned.connections) {
    if (externalNodeIds.has(conn.sourceNodeId) || externalNodeIds.has(conn.targetNodeId)) {
      continue;
    }
    let fromSet = adjacency.get(conn.sourceNodeId);
    if (!fromSet) {
      fromSet = new Set();
      adjacency.set(conn.sourceNodeId, fromSet);
    }
    fromSet.add(conn.targetNodeId);

    let toSet = adjacency.get(conn.targetNodeId);
    if (!toSet) {
      toSet = new Set();
      adjacency.set(conn.targetNodeId, toSet);
    }
    toSet.add(conn.sourceNodeId);
  }

  const keptNodeIds = new Set<string>(seedNodeIds);
  const queue = [...seedNodeIds];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const neighbors = adjacency.get(currentId);
    if (!neighbors) continue;
    for (const neighborId of neighbors) {
      if (externalNodeIds.has(neighborId) || keptNodeIds.has(neighborId)) continue;
      keptNodeIds.add(neighborId);
      queue.push(neighborId);
    }
  }

  const prunedNodes = cloned.nodes.filter((node) => keptNodeIds.has(node.id));
  if (prunedNodes.length === 0) return null;

  const prunedConnections = cloned.connections.filter(
    (conn) => keptNodeIds.has(conn.sourceNodeId) && keptNodeIds.has(conn.targetNodeId),
  );

  let prunedFrames = cloned.frames;
  if (Array.isArray(cloned.frames)) {
    const nextFrames = cloned.frames
      .map((frame) => {
        const nextChildNodeIds = frame.childNodeIds.filter((id) => keptNodeIds.has(id));
        if (nextChildNodeIds.length === 0) return null;
        if (nextChildNodeIds.length === frame.childNodeIds.length) return frame;
        const { bakedData: _dropBaked, ...restFrame } = frame;
        const nextExposedParams = restFrame.exposedParams?.filter((param) =>
          keptNodeIds.has(param.nodeId),
        );
        return {
          ...restFrame,
          isBaked: false,
          childNodeIds: nextChildNodeIds,
          ...(nextExposedParams && nextExposedParams.length > 0
            ? { exposedParams: nextExposedParams }
            : {}),
        };
      })
      .filter((frame): frame is NonNullable<typeof frame> => frame !== null);
    prunedFrames = nextFrames.length > 0 ? nextFrames : undefined;
  }

  return {
    ...cloned,
    nodes: prunedNodes,
    connections: prunedConnections,
    ...(prunedFrames ? { frames: prunedFrames } : {}),
  };
}

function resolvePageById(project: FolioProject, pageId: string | undefined): FolioPage {
  if (project.pages.length === 0) {
    throw new Error('Cannot extract from a project with no pages.');
  }
  const targetId = pageId?.trim() || project.activePageId;
  const page = project.pages.find((item) => item.id === targetId);
  if (!page) {
    throw new Error(`Page "${targetId}" was not found in the project.`);
  }
  return page;
}

function extractNormalizedNodesSubset(
  sourceNodes: readonly DesignNode[],
  requestedNodeIds: readonly string[],
  sourceLabel: string,
  options: {
    readonly includeDescendants: boolean;
    readonly includeClippingMaskBases: boolean;
  },
): DesignNode[] {
  const normalizedIds = normalizeIdList(requestedNodeIds);
  if (normalizedIds.length === 0) {
    throw new Error('Select at least one node on the canvas to extract a node template.');
  }

  const nodeById = new Map(sourceNodes.map((node) => [node.id, node]));
  for (const id of normalizedIds) {
    if (!nodeById.has(id)) {
      throw new Error(`Selected node "${id}" was not found in ${sourceLabel}.`);
    }
  }

  const includedIds = new Set<string>(
    options.includeDescendants
      ? expandSelectedLayerIds(sourceNodes, normalizedIds)
      : normalizedIds,
  );

  if (options.includeClippingMaskBases) {
    let added = true;
    while (added) {
      added = false;
      for (const id of [...includedIds]) {
        const node = nodeById.get(id);
        const maskBaseId = node?.clipMaskBaseId;
        if (maskBaseId && maskBaseId !== id && nodeById.has(maskBaseId) && !includedIds.has(maskBaseId)) {
          const toAdd = options.includeDescendants
            ? expandSelectedLayerIds(sourceNodes, [maskBaseId])
            : [maskBaseId];
          for (const expandedId of toAdd) {
            if (!includedIds.has(expandedId)) {
              includedIds.add(expandedId);
              added = true;
            }
          }
        }
      }
    }
  }

  // Preserve original document stacking order and clean up only external dangling parent/mask links.
  const extracted: DesignNode[] = [];
  for (const sourceNode of sourceNodes) {
    if (!includedIds.has(sourceNode.id)) continue;
    const cloned = structuredClone(sourceNode);
    if (cloned.parentId && !includedIds.has(cloned.parentId)) {
      delete cloned.parentId;
    }
    if (cloned.clipMaskBaseId && (!includedIds.has(cloned.clipMaskBaseId) || cloned.clipMaskBaseId === cloned.id)) {
      delete cloned.clipMaskBaseId;
    }
    extracted.push(cloned);
  }

  return extracted;
}

/**
 * Extracts one or more native FOLIO Pages along with their referenced Components,
 * Animations, State Machines, Rigs (inside `page.document.rigs`), Logic Graphs,
 * and required Assets. Never mutates the source project.
 */
export function extractPageTemplateContent(
  project: FolioProject,
  options: ExtractPageTemplateOptions = {},
): TemplateExtractionResult {
  if (project.pages.length === 0) {
    throw new Error('Cannot extract a page template from a project with no pages.');
  }

  let requestedPageIds: string[];
  if (options.pageIds !== undefined) {
    requestedPageIds = normalizeIdList(options.pageIds);
    if (requestedPageIds.length === 0) {
      throw new Error('Select at least one page to extract a page template.');
    }
  } else {
    const singleId = options.pageId?.trim() || project.activePageId;
    if (!singleId) {
      throw new Error('Select at least one page to extract a page template.');
    }
    requestedPageIds = [singleId];
  }

  const pageById = new Map(project.pages.map((page) => [page.id, page]));
  const includeRigs = options.includeRigs !== false;
  const extractedPages: FolioPage[] = [];

  for (const pageId of requestedPageIds) {
    const page = pageById.get(pageId);
    if (!page) {
      throw new Error(`Page "${pageId}" was not found in the project.`);
    }
    const clonedPage = structuredClone(page);
    if (!includeRigs) {
      delete clonedPage.document.rigs;
    }
    extractedPages.push(clonedPage);
  }

  const pageIdSet = new Set(extractedPages.map((page) => page.id));
  const allPageNodes = extractedPages.flatMap((page) => page.document.nodes);
  const pageNodeIdSet = new Set(allPageNodes.map((node) => node.id));

  const includeComponents = options.includeComponents !== false;
  const includeAnimations = options.includeAnimations !== false;
  const includeStateMachines = options.includeStateMachines !== false;
  const includeLogicGraphs = options.includeLogicGraphs !== false;
  const includeProjectLogicGraphs = options.includeProjectLogicGraphs === true;
  const includeAssets = options.includeAssets !== false;

  const extractedComponents = includeComponents
    ? resolveTransitiveComponentsFromNodes(project, allPageNodes, [], {
        includeAnimations,
        includeStateMachines,
        includeRigs,
      })
    : [];

  const componentIdSet = new Set(extractedComponents.map((component) => component.id));

  const extractedStateMachines: AnimationStateMachine[] = includeStateMachines
    ? (project.stateMachines ?? [])
        .filter((machine) => !machine.pageId || pageIdSet.has(machine.pageId))
        .map((machine) => structuredClone(machine))
    : [];

  const smClipDeps = new Set<string>();
  for (const machine of extractedStateMachines) {
    for (const state of machine.states) {
      if (state.clipId) smClipDeps.add(state.clipId);
    }
  }

  const extractedAnimations: AnimationClip[] = [];
  if (includeAnimations || smClipDeps.size > 0) {
    for (const clip of project.animations ?? []) {
      const belongsToPage = !clip.pageId || pageIdSet.has(clip.pageId);
      if ((includeAnimations && belongsToPage) || smClipDeps.has(clip.id)) {
        extractedAnimations.push(structuredClone(clip));
      }
    }
  }

  const animationIdSet = new Set(extractedAnimations.map((clip) => clip.id));
  const stateMachineIdSet = new Set(extractedStateMachines.map((machine) => machine.id));

  const extractedLogicGraphs: LogicGraph[] = [];
  if (includeLogicGraphs) {
    for (const graph of project.logicGraphs) {
      const matchesPage =
        graph.scope === 'page' && (!graph.targetId || pageIdSet.has(graph.targetId));
      const matchesComponent =
        graph.scope === 'component' &&
        typeof graph.targetId === 'string' &&
        componentIdSet.has(graph.targetId);
      const matchesProject =
        graph.scope === 'project' &&
        (includeProjectLogicGraphs ||
          doesLogicGraphReferenceEntities(graph, {
            nodeIds: pageNodeIdSet,
            componentIds: componentIdSet,
            animationIds: animationIdSet,
            stateMachineIds: stateMachineIdSet,
          }));
      if (matchesPage || matchesComponent || matchesProject) {
        extractedLogicGraphs.push(cloneSanitizedLogicGraph(graph));
      }
    }
  }

  const extractedAssets = includeAssets
    ? collectReferencedAssets(project, [
        allPageNodes,
        ...extractedComponents.map((component) => component.document.nodes),
      ])
    : [];

  const content = buildCleanContent({
    pages: extractedPages,
    components: extractedComponents,
    animations: extractedAnimations,
    stateMachines: extractedStateMachines,
    logicGraphs: extractedLogicGraphs,
    assets: extractedAssets,
  });

  return {
    suggestedKind: 'page',
    content,
    manifest: deriveTemplateManifest(content),
  };
}

/**
 * Extracts one or more native FOLIO ComponentDefinitions from the Component Rack
 * along with transitive nested components, embedded animations/state machines/rigs,
 * component-scoped Logic Graphs, and required Assets. Never mutates the source project.
 */
export function extractComponentTemplateContent(
  project: FolioProject,
  options: ExtractComponentTemplateOptions,
): TemplateExtractionResult {
  const requestedIds = normalizeIdList(
    options.componentIds !== undefined
      ? options.componentIds
      : options.componentId
        ? [options.componentId]
        : [],
  );
  if (requestedIds.length === 0) {
    throw new Error('Select at least one component to extract a component template.');
  }

  const byId = new Map(project.components.map((component) => [component.id, component]));
  for (const id of requestedIds) {
    if (!byId.has(id)) {
      throw new Error(`Component "${id}" was not found in the project.`);
    }
  }

  const cloneOpts = {
    includeAnimations: options.includeAnimations !== false,
    includeStateMachines: options.includeStateMachines !== false,
    includeRigs: options.includeRigs !== false,
  };
  const includeNestedComponents = options.includeNestedComponents !== false;
  const includeLogicGraphs = options.includeLogicGraphs !== false;
  const includeAssets = options.includeAssets !== false;

  const extractedComponents = includeNestedComponents
    ? resolveTransitiveComponentsFromNodes(project, [], requestedIds, cloneOpts)
    : requestedIds.map((id) => cloneComponentWithOptions(byId.get(id)!, cloneOpts));

  const componentIdSet = new Set(extractedComponents.map((component) => component.id));

  const extractedLogicGraphs = includeLogicGraphs
    ? project.logicGraphs
        .filter(
          (graph) =>
            graph.scope === 'component' &&
            typeof graph.targetId === 'string' &&
            componentIdSet.has(graph.targetId),
        )
        .map((graph) => cloneSanitizedLogicGraph(graph))
    : [];

  const extractedAssets = includeAssets
    ? collectReferencedAssets(
        project,
        extractedComponents.map((component) => component.document.nodes),
      )
    : [];

  const content = buildCleanContent({
    components: extractedComponents,
    logicGraphs: extractedLogicGraphs,
    assets: extractedAssets,
  });

  return {
    suggestedKind: 'component',
    content,
    manifest: deriveTemplateManifest(content),
  };
}

/**
 * Extracts selected Canvas DesignNodes (from a Page or Component Master document),
 * preserving parent-child hierarchy, clipping-mask links, referenced Components,
 * targeted Animations, State Machines, Rigs, Logic Graphs, and Assets.
 * Never mutates the source project.
 */
export function extractNodeSelectionTemplateContent(
  project: FolioProject,
  options: ExtractNodeSelectionTemplateOptions,
): TemplateExtractionResult {
  const includeDescendants = options.includeDescendants !== false;
  const includeClippingMaskBases = options.includeClippingMaskBases !== false;
  const includeReferencedComponents = options.includeReferencedComponents !== false;
  const includeRelatedAnimations = options.includeRelatedAnimations !== false;
  const includeRelatedStateMachines = options.includeRelatedStateMachines !== false;
  const includeRelatedRigs = options.includeRelatedRigs !== false;
  const includeRelatedLogicGraphs = options.includeRelatedLogicGraphs !== false;
  const includeAssets = options.includeAssets !== false;

  let sourceDoc: FolioDocument;
  let sourceLabel: string;
  let sourceScope: 'page' | 'component';
  let sourceTargetId: string;
  let sourceClips: readonly AnimationClip[];
  let sourceMachines: readonly AnimationStateMachine[];

  if (options.componentId) {
    const component = project.components.find((item) => item.id === options.componentId);
    if (!component) {
      throw new Error(`Component "${options.componentId}" was not found in the project.`);
    }
    sourceDoc = component.document;
    sourceLabel = `component "${component.id}"`;
    sourceScope = 'component';
    sourceTargetId = component.id;
    sourceClips = component.animations ?? [];
    sourceMachines = component.stateMachines ?? [];
  } else {
    const page = resolvePageById(project, options.pageId);
    sourceDoc = page.document;
    sourceLabel = `page "${page.id}"`;
    sourceScope = 'page';
    sourceTargetId = page.id;
    sourceClips = (project.animations ?? []).filter(
      (clip) => !clip.pageId || clip.pageId === page.id,
    );
    sourceMachines = (project.stateMachines ?? []).filter(
      (machine) => !machine.pageId || machine.pageId === page.id,
    );
  }

  const extractedNodes = extractNormalizedNodesSubset(
    sourceDoc.nodes,
    options.nodeIds,
    sourceLabel,
    {
      includeDescendants,
      includeClippingMaskBases,
    },
  );
  const extractedNodeIdSet = new Set(extractedNodes.map((node) => node.id));

  const extractedComponents = includeReferencedComponents
    ? resolveTransitiveComponentsFromNodes(project, extractedNodes)
    : [];
  const componentIdSet = new Set(extractedComponents.map((component) => component.id));

  // 1. Collect rigs bound to any extracted node (bindings cleanly filtered to extracted nodes).
  const sourceRigsById = new Map((sourceDoc.rigs ?? []).map((rig) => [rig.id, rig]));
  const extractedRigMap = new Map<string, RigDefinition>();
  if (includeRelatedRigs) {
    for (const rig of sourceDoc.rigs ?? []) {
      const matchingBindings = rig.bindings.filter((binding) =>
        extractedNodeIdSet.has(binding.targetNodeId),
      );
      if (matchingBindings.length > 0) {
        const clonedRig = structuredClone(rig);
        clonedRig.bindings = structuredClone(matchingBindings);
        extractedRigMap.set(clonedRig.id, clonedRig);
      }
    }
  }

  // 2. Collect clips targeting extracted nodes or extracted rigs.
  const extractedAnimations: AnimationClip[] = [];
  if (includeRelatedAnimations) {
    for (const clip of sourceClips) {
      const matchingTracks = clip.tracks.filter((track) =>
        extractedNodeIdSet.has(track.targetNodeId),
      );
      const matchingMotionPaths = (clip.motionPaths ?? []).filter((mp) =>
        extractedNodeIdSet.has(mp.targetNodeId),
      );
      const matchingBoneTracks = (clip.boneTracks ?? []).filter((bt) =>
        extractedRigMap.has(bt.rigId),
      );
      if (
        matchingTracks.length === 0 &&
        matchingMotionPaths.length === 0 &&
        matchingBoneTracks.length === 0
      ) {
        continue;
      }
      const clonedClip = structuredClone(clip);
      clonedClip.tracks = structuredClone(matchingTracks);
      if (matchingMotionPaths.length > 0) {
        clonedClip.motionPaths = structuredClone(matchingMotionPaths);
      } else {
        delete clonedClip.motionPaths;
      }
      if (matchingBoneTracks.length > 0) {
        clonedClip.boneTracks = structuredClone(matchingBoneTracks);
      } else {
        delete clonedClip.boneTracks;
      }
      extractedAnimations.push(clonedClip);
    }
  }

  const includedClipIds = new Set(extractedAnimations.map((clip) => clip.id));

  // 3. Collect State Machines referencing any included clip (and pull any extra clip/rig deps).
  const extractedStateMachines: AnimationStateMachine[] = [];
  if (includeRelatedStateMachines && includedClipIds.size > 0) {
    const sourceClipsById = new Map(sourceClips.map((clip) => [clip.id, clip]));
    for (const machine of sourceMachines) {
      const referencesIncludedClip = machine.states.some(
        (state) => state.clipId !== null && includedClipIds.has(state.clipId),
      );
      if (!referencesIncludedClip) continue;
      extractedStateMachines.push(structuredClone(machine));
      for (const state of machine.states) {
        if (!state.clipId || includedClipIds.has(state.clipId)) continue;
        const depClip = sourceClipsById.get(state.clipId);
        if (!depClip) continue;
        const clonedDep = structuredClone(depClip);
        clonedDep.tracks = clonedDep.tracks.filter((track) =>
          extractedNodeIdSet.has(track.targetNodeId),
        );
        if (clonedDep.motionPaths) {
          clonedDep.motionPaths = clonedDep.motionPaths.filter((mp) =>
            extractedNodeIdSet.has(mp.targetNodeId),
          );
          if (clonedDep.motionPaths.length === 0) delete clonedDep.motionPaths;
        }
        if (clonedDep.boneTracks && includeRelatedRigs) {
          for (const bt of clonedDep.boneTracks) {
            if (!extractedRigMap.has(bt.rigId)) {
              const sourceRig = sourceRigsById.get(bt.rigId);
              if (sourceRig) {
                const clonedRig = structuredClone(sourceRig);
                clonedRig.bindings = clonedRig.bindings.filter((b) =>
                  extractedNodeIdSet.has(b.targetNodeId),
                );
                extractedRigMap.set(clonedRig.id, clonedRig);
              }
            }
          }
        }
        extractedAnimations.push(clonedDep);
        includedClipIds.add(clonedDep.id);
      }
    }
  }

  const stateMachineIdSet = new Set(extractedStateMachines.map((machine) => machine.id));

  // 4. Collect matching Logic Graphs (sanitized).
  const extractedLogicGraphs: LogicGraph[] = [];
  if (includeRelatedLogicGraphs) {
    for (const graph of project.logicGraphs) {
      const scopeMatches =
        graph.scope === 'project' ||
        (graph.scope === sourceScope && (!graph.targetId || graph.targetId === sourceTargetId)) ||
        (graph.scope === 'component' &&
          typeof graph.targetId === 'string' &&
          componentIdSet.has(graph.targetId));
      if (!scopeMatches) continue;
      const isDirectComponentGraph =
        graph.scope === 'component' &&
        typeof graph.targetId === 'string' &&
        componentIdSet.has(graph.targetId);
      if (isDirectComponentGraph) {
        extractedLogicGraphs.push(cloneSanitizedLogicGraph(graph));
      } else {
        const pruned = pruneLogicGraphToExtractedEntities(graph, {
          nodeIds: extractedNodeIdSet,
          componentIds: componentIdSet,
          animationIds: includedClipIds,
          stateMachineIds: stateMachineIdSet,
        });
        if (pruned) {
          extractedLogicGraphs.push(pruned);
        }
      }
    }
  }

  const extractedAssets = includeAssets
    ? collectReferencedAssets(project, [
        extractedNodes,
        ...extractedComponents.map((component) => component.document.nodes),
      ])
    : [];

  const content = buildCleanContent({
    nodes: extractedNodes,
    components: extractedComponents,
    animations: extractedAnimations,
    stateMachines: extractedStateMachines,
    rigs: [...extractedRigMap.values()],
    logicGraphs: extractedLogicGraphs,
    assets: extractedAssets,
  });

  return {
    suggestedKind: 'node',
    content,
    manifest: deriveTemplateManifest(content),
  };
}

/**
 * Extracts selected native Animation Clips, Animation State Machines, and/or Rigs
 * from a Page or Component Master scope. Automatically pulls Animation Clips
 * referenced by selected State Machines and Rigs referenced by clips' `boneTracks`.
 * Never mutates the source project.
 */
export function extractAnimationTemplateContent(
  project: FolioProject,
  options: ExtractAnimationTemplateOptions = {},
): TemplateExtractionResult {
  const requestedAnimationIds = normalizeIdList(options.animationIds);
  const requestedStateMachineIds = normalizeIdList(options.stateMachineIds);
  const requestedRigIds = normalizeIdList(options.rigIds);

  if (
    requestedAnimationIds.length === 0 &&
    requestedStateMachineIds.length === 0 &&
    requestedRigIds.length === 0
  ) {
    throw new Error(
      'Select at least one animation clip, state machine, or rig to extract an animation template.',
    );
  }

  let availableClips: readonly AnimationClip[];
  let availableMachines: readonly AnimationStateMachine[];
  let availableRigs: readonly RigDefinition[];
  let scopeLabel: string;

  const source = options.source;
  if (source?.scope === 'component') {
    const component = project.components.find((item) => item.id === source.componentId);
    if (!component) {
      throw new Error(`Component "${source.componentId}" was not found in the project.`);
    }
    availableClips = component.animations ?? [];
    availableMachines = component.stateMachines ?? [];
    availableRigs = component.document.rigs ?? [];
    scopeLabel = `component "${component.id}"`;
  } else {
    const page = resolvePageById(project, source?.pageId);
    availableClips = (project.animations ?? []).filter(
      (clip) => !clip.pageId || clip.pageId === page.id,
    );
    availableMachines = (project.stateMachines ?? []).filter(
      (machine) => !machine.pageId || machine.pageId === page.id,
    );
    availableRigs = page.document.rigs ?? [];
    scopeLabel = `page "${page.id}"`;
  }

  const clipById = new Map(availableClips.map((clip) => [clip.id, clip]));
  const machineById = new Map(availableMachines.map((machine) => [machine.id, machine]));
  const rigById = new Map(availableRigs.map((rig) => [rig.id, rig]));

  const includeReferencedClips = options.includeReferencedClips !== false;
  const includeReferencedRigs = options.includeReferencedRigs !== false;

  const extractedClips: AnimationClip[] = [];
  const includedClipIds = new Set<string>();
  const addClip = (clip: AnimationClip) => {
    if (includedClipIds.has(clip.id)) return;
    includedClipIds.add(clip.id);
    extractedClips.push(structuredClone(clip));
  };

  for (const id of requestedAnimationIds) {
    const clip = clipById.get(id);
    if (!clip) {
      throw new Error(`Animation clip "${id}" was not found in ${scopeLabel}.`);
    }
    addClip(clip);
  }

  const extractedMachines: AnimationStateMachine[] = [];
  for (const id of requestedStateMachineIds) {
    const machine = machineById.get(id);
    if (!machine) {
      throw new Error(`Animation state machine "${id}" was not found in ${scopeLabel}.`);
    }
    extractedMachines.push(structuredClone(machine));
    if (includeReferencedClips) {
      for (const state of machine.states) {
        if (!state.clipId) continue;
        const depClip = clipById.get(state.clipId);
        if (depClip) addClip(depClip);
      }
    }
  }

  const extractedRigs: RigDefinition[] = [];
  const includedRigIds = new Set<string>();
  const addRig = (rig: RigDefinition) => {
    if (includedRigIds.has(rig.id)) return;
    includedRigIds.add(rig.id);
    extractedRigs.push(structuredClone(rig));
  };

  for (const id of requestedRigIds) {
    const rig = rigById.get(id);
    if (!rig) {
      throw new Error(`Rig "${id}" was not found in ${scopeLabel}.`);
    }
    addRig(rig);
  }

  if (includeReferencedRigs) {
    for (const clip of extractedClips) {
      for (const boneTrack of clip.boneTracks ?? []) {
        const depRig = rigById.get(boneTrack.rigId);
        if (depRig) addRig(depRig);
      }
    }
  }

  const content = buildCleanContent({
    animations: extractedClips,
    stateMachines: extractedMachines,
    rigs: extractedRigs,
  });

  return {
    suggestedKind: 'animation',
    content,
    manifest: deriveTemplateManifest(content),
  };
}

/**
 * Extracts a deliberate multi-category Bundle combining any mix of Pages, Components,
 * Canvas Node selections, Animations, State Machines, Rigs, Logic Graphs, and Assets,
 * with automatic deduplication by ID and transitive dependency resolution.
 * Never mutates the source project.
 */
export function extractBundleTemplateContent(
  project: FolioProject,
  options: ExtractBundleTemplateOptions,
): TemplateExtractionResult {
  const pageIds = normalizeIdList(options.pageIds);
  const componentIds = normalizeIdList(options.componentIds);
  const nodeSelections = options.nodeSelections ?? [];
  const animationIds = normalizeIdList(options.animationIds);
  const stateMachineIds = normalizeIdList(options.stateMachineIds);
  const rigIds = normalizeIdList(options.rigIds);
  const logicGraphIds = normalizeIdList(options.logicGraphIds);
  const explicitAssetIds = normalizeIdList(options.assetIds);

  const hasNodeSelections = nodeSelections.length > 0;
  if (
    pageIds.length === 0 &&
    componentIds.length === 0 &&
    !hasNodeSelections &&
    animationIds.length === 0 &&
    stateMachineIds.length === 0 &&
    rigIds.length === 0 &&
    logicGraphIds.length === 0 &&
    explicitAssetIds.length === 0
  ) {
    throw new Error('Select at least one item to extract a bundle template.');
  }

  const includeDependencies = options.includeDependencies !== false;

  const pages: FolioPage[] = [];
  const components: ComponentDefinition[] = [];
  const nodes: DesignNode[] = [];
  const animations: AnimationClip[] = [];
  const stateMachines: AnimationStateMachine[] = [];
  const rigs: RigDefinition[] = [];
  const logicGraphs: LogicGraph[] = [];
  const assets: AssetReference[] = [];

  if (pageIds.length > 0) {
    const pageResult = extractPageTemplateContent(project, {
      pageIds,
      includeComponents: includeDependencies,
      includeAnimations: includeDependencies,
      includeStateMachines: includeDependencies,
      includeRigs: true,
      includeLogicGraphs: includeDependencies,
      includeAssets: includeDependencies,
    });
    if (pageResult.content.pages) pages.push(...pageResult.content.pages);
    if (pageResult.content.components) components.push(...pageResult.content.components);
    if (pageResult.content.animations) animations.push(...pageResult.content.animations);
    if (pageResult.content.stateMachines) stateMachines.push(...pageResult.content.stateMachines);
    if (pageResult.content.logicGraphs) logicGraphs.push(...pageResult.content.logicGraphs);
    if (pageResult.content.assets) assets.push(...pageResult.content.assets);
  }

  if (componentIds.length > 0) {
    const compResult = extractComponentTemplateContent(project, {
      componentIds,
      includeNestedComponents: includeDependencies,
      includeAnimations: true,
      includeStateMachines: true,
      includeRigs: true,
      includeLogicGraphs: includeDependencies,
      includeAssets: includeDependencies,
    });
    if (compResult.content.components) components.push(...compResult.content.components);
    if (compResult.content.logicGraphs) logicGraphs.push(...compResult.content.logicGraphs);
    if (compResult.content.assets) assets.push(...compResult.content.assets);
  }

  for (const selection of nodeSelections) {
    const nodeResult = extractNodeSelectionTemplateContent(project, {
      nodeIds: selection.nodeIds,
      pageId: selection.pageId,
      componentId: selection.componentId,
      includeDescendants: selection.includeDescendants,
      includeClippingMaskBases: selection.includeClippingMaskBases,
      includeReferencedComponents: includeDependencies,
      includeRelatedAnimations: includeDependencies,
      includeRelatedStateMachines: includeDependencies,
      includeRelatedRigs: includeDependencies,
      includeRelatedLogicGraphs: includeDependencies,
      includeAssets: includeDependencies,
    });
    if (nodeResult.content.nodes) nodes.push(...nodeResult.content.nodes);
    if (nodeResult.content.components) components.push(...nodeResult.content.components);
    if (nodeResult.content.animations) animations.push(...nodeResult.content.animations);
    if (nodeResult.content.stateMachines) stateMachines.push(...nodeResult.content.stateMachines);
    if (nodeResult.content.rigs) rigs.push(...nodeResult.content.rigs);
    if (nodeResult.content.logicGraphs) logicGraphs.push(...nodeResult.content.logicGraphs);
    if (nodeResult.content.assets) assets.push(...nodeResult.content.assets);
  }

  // Build global lookup maps across project pages & components for explicit standalone picks.
  const allClipsById = new Map<string, AnimationClip>();
  for (const clip of project.animations ?? []) allClipsById.set(clip.id, clip);
  for (const component of project.components) {
    for (const clip of component.animations ?? []) {
      if (!allClipsById.has(clip.id)) allClipsById.set(clip.id, clip);
    }
  }

  const allMachinesById = new Map<string, AnimationStateMachine>();
  for (const machine of project.stateMachines ?? []) allMachinesById.set(machine.id, machine);
  for (const component of project.components) {
    for (const machine of component.stateMachines ?? []) {
      if (!allMachinesById.has(machine.id)) allMachinesById.set(machine.id, machine);
    }
  }

  const allRigsById = new Map<string, RigDefinition>();
  for (const page of project.pages) {
    for (const rig of page.document.rigs ?? []) {
      if (!allRigsById.has(rig.id)) allRigsById.set(rig.id, rig);
    }
  }
  for (const component of project.components) {
    for (const rig of component.document.rigs ?? []) {
      if (!allRigsById.has(rig.id)) allRigsById.set(rig.id, rig);
    }
  }

  const allLogicGraphsById = new Map(project.logicGraphs.map((graph) => [graph.id, graph]));
  const allAssetsById = new Map(project.assets.map((asset) => [asset.id, asset]));

  for (const id of animationIds) {
    const clip = allClipsById.get(id);
    if (!clip) throw new Error(`Animation clip "${id}" was not found in the project.`);
    animations.push(structuredClone(clip));
  }

  for (const id of stateMachineIds) {
    const machine = allMachinesById.get(id);
    if (!machine) throw new Error(`Animation state machine "${id}" was not found in the project.`);
    stateMachines.push(structuredClone(machine));
    if (includeDependencies) {
      for (const state of machine.states) {
        if (!state.clipId) continue;
        const depClip = allClipsById.get(state.clipId);
        if (depClip) animations.push(structuredClone(depClip));
      }
    }
  }

  for (const id of rigIds) {
    const rig = allRigsById.get(id);
    if (!rig) throw new Error(`Rig "${id}" was not found in the project.`);
    rigs.push(structuredClone(rig));
  }

  if (includeDependencies) {
    for (const clip of animations) {
      for (const boneTrack of clip.boneTracks ?? []) {
        const depRig = allRigsById.get(boneTrack.rigId);
        if (depRig) rigs.push(structuredClone(depRig));
      }
    }
  }

  for (const id of logicGraphIds) {
    const graph = allLogicGraphsById.get(id);
    if (!graph) throw new Error(`Logic graph "${id}" was not found in the project.`);
    logicGraphs.push(cloneSanitizedLogicGraph(graph));
  }

  for (const id of explicitAssetIds) {
    const asset = allAssetsById.get(id);
    if (!asset) throw new Error(`Asset "${id}" was not found in the project.`);
    assets.push(structuredClone(asset));
  }

  // Ensure any assets referenced by included pages, components, or standalone nodes are collected.
  if (includeDependencies) {
    const referencedAssets = collectReferencedAssets(
      project,
      [
        nodes,
        ...pages.map((page) => page.document.nodes),
        ...components.map((component) => component.document.nodes),
      ],
      explicitAssetIds,
    );
    assets.push(...referencedAssets);
  }

  const content = buildCleanContent({
    pages,
    components,
    nodes,
    animations,
    stateMachines,
    rigs,
    logicGraphs,
    assets,
  });

  return {
    suggestedKind: 'bundle',
    content,
    manifest: deriveTemplateManifest(content),
  };
}

/**
 * Wraps an extracted native payload into a validated `TemplatePackageRecord`.
 * Author-supplied `metadata.kind` is always preserved as the primary template category
 * while the derived manifest exposes all detected secondary content counts.
 */
export function createTemplatePackageFromExtraction(
  extraction: TemplateExtractionResult,
  options: CreateTemplatePackageFromExtractionOptions,
): TemplatePackageRecord {
  const metadata: TemplatePackageMetadata = {
    ...options.metadata,
    kind: options.metadata.kind ?? extraction.suggestedKind,
  };
  return createTemplatePackage(
    {
      ownerType: options.ownerType,
      metadata,
      content: extraction.content,
    },
    {
      id: options.id,
      now: options.now,
    },
  );
}
