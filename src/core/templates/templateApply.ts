import { createComponentInstance } from '../document/components';
import { remapNodeMediaFillAssetIds } from '../document/mediaFill';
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
  TEMPLATE_PACKAGE_FORMAT,
  type TemplateKind,
  type TemplatePackageContent,
  type TemplatePackageRecord,
} from './templatePackage';

export type TemplateApplyMode =
  | 'auto'
  | 'page'
  | 'component-rack'
  | 'component-with-instance'
  | 'nodes'
  | 'animation'
  | 'bundle';

export type ResolvedTemplateApplyMode = Exclude<TemplateApplyMode, 'auto'>;

export interface TemplateApplyModeOption {
  readonly mode: ResolvedTemplateApplyMode;
  readonly label: string;
  readonly description: string;
  readonly recommended: boolean;
}

export interface TemplateApplyOptions {
  readonly mode?: TemplateApplyMode;
  readonly activePageId?: string;
  readonly activeApplicationId?: string;
  readonly selectedNodeIds?: readonly string[];
  /** Explicit canvas node ID to retarget when applying an animation/rig/SM template. */
  readonly targetNodeId?: string | null;
  /** Stagger index used when placing nodes or instances onto the active canvas. */
  readonly insertOffsetIndex?: number;
  /** Deterministic ISO timestamp override for tests. */
  readonly now?: string;
  /** Deterministic ID factory override for tests. */
  readonly createId?: (prefix: string) => string;
}

export interface TemplateApplyIdMap {
  readonly pages: Record<string, string>;
  readonly documents: Record<string, string>;
  readonly nodes: Record<string, string>;
  readonly components: Record<string, string>;
  readonly rigs: Record<string, string>;
  readonly bones: Record<string, string>;
  readonly animations: Record<string, string>;
  readonly stateMachines: Record<string, string>;
  readonly logicGraphs: Record<string, string>;
  readonly assets: Record<string, string>;
}

export interface TemplateApplyPlan {
  readonly resolvedMode: ResolvedTemplateApplyMode;
  readonly assetsToUpsert: AssetReference[];
  readonly componentsToCreate: ComponentDefinition[];
  readonly pagesToCreate: FolioPage[];
  readonly activatePageId: string | null;
  readonly targetPageIdForCanvasOps: string;
  readonly nodesToCreate: DesignNode[];
  readonly rigsToCreate: RigDefinition[];
  readonly animationsToCreate: AnimationClip[];
  readonly stateMachinesToCreate: AnimationStateMachine[];
  readonly logicGraphsToCreate: LogicGraph[];
  readonly selectNodeIds: string[];
  readonly warnings: string[];
  readonly idMap: TemplateApplyIdMap;
  readonly summary: string;
}

function isTemplateRecord(
  source: TemplatePackageRecord | TemplatePackageContent,
): source is TemplatePackageRecord {
  return (
    typeof source === 'object' &&
    source !== null &&
    'format' in source &&
    (source as { format?: unknown }).format === TEMPLATE_PACKAGE_FORMAT &&
    'draft' in source
  );
}

function defaultCreateId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${random}`;
}

function collectExistingProjectIds(project: FolioProject): Set<string> {
  const used = new Set<string>();
  for (const page of project.pages) {
    used.add(page.id);
    used.add(page.document.id);
    for (const node of page.document.nodes) used.add(node.id);
    for (const rig of page.document.rigs ?? []) {
      used.add(rig.id);
      for (const bone of rig.bones) used.add(bone.id);
      for (const binding of rig.bindings) used.add(binding.id);
    }
  }
  for (const component of project.components) {
    used.add(component.id);
    used.add(component.document.id);
    for (const node of component.document.nodes) used.add(node.id);
    for (const rig of component.document.rigs ?? []) {
      used.add(rig.id);
      for (const bone of rig.bones) used.add(bone.id);
      for (const binding of rig.bindings) used.add(binding.id);
    }
    for (const clip of component.animations ?? []) {
      used.add(clip.id);
      for (const track of clip.tracks) {
        used.add(track.id);
        for (const kf of track.keyframes) used.add(kf.id);
      }
      for (const bt of clip.boneTracks ?? []) {
        used.add(bt.id);
        for (const kf of bt.keyframes) used.add(kf.id);
      }
    }
    for (const sm of component.stateMachines ?? []) used.add(sm.id);
  }
  for (const clip of project.animations ?? []) {
    used.add(clip.id);
    for (const track of clip.tracks) {
      used.add(track.id);
      for (const kf of track.keyframes) used.add(kf.id);
    }
    for (const bt of clip.boneTracks ?? []) {
      used.add(bt.id);
      for (const kf of bt.keyframes) used.add(kf.id);
    }
  }
  for (const sm of project.stateMachines ?? []) used.add(sm.id);
  for (const graph of project.logicGraphs) {
    used.add(graph.id);
    for (const node of graph.nodes) used.add(node.id);
    for (const conn of graph.connections) used.add(conn.id);
    for (const frame of graph.frames ?? []) used.add(frame.id);
  }
  for (const asset of project.assets) used.add(asset.id);
  return used;
}

function createUniqueIdAllocator(
  usedIds: Set<string>,
  factory: (prefix: string) => string,
): (prefix: string) => string {
  let seq = 1;
  return (prefix: string) => {
    let candidate = factory(prefix);
    while (usedIds.has(candidate)) {
      candidate = `${prefix}-${seq++}-${Math.random().toString(36).slice(2, 6)}`;
    }
    usedIds.add(candidate);
    return candidate;
  };
}

function slugifyName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'page';
}

function allocateUniqueRoute(
  desiredRoute: string,
  pageName: string,
  usedRoutes: Set<string>,
): string {
  const normalizedBase =
    desiredRoute.trim() === '' || desiredRoute.trim() === '/'
      ? `/${slugifyName(pageName)}`
      : desiredRoute.startsWith('/')
        ? desiredRoute.replace(/\/+$/, '') || `/${slugifyName(pageName)}`
        : `/${desiredRoute.replace(/^\/+|\/+$/g, '')}`;

  if (!usedRoutes.has(normalizedBase)) {
    usedRoutes.add(normalizedBase);
    return normalizedBase;
  }

  let suffix = 2;
  while (usedRoutes.has(`${normalizedBase}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${normalizedBase}-${suffix}`;
  usedRoutes.add(unique);
  return unique;
}

function allocateUniqueDisplayName(desiredName: string, usedNames: Set<string>): string {
  const trimmed = desiredName.trim() || 'Untitled';
  const key = trimmed.toLowerCase();
  if (!usedNames.has(key)) {
    usedNames.add(key);
    return trimmed;
  }
  let suffix = 2;
  while (usedNames.has(`${trimmed} (${suffix})`.toLowerCase())) {
    suffix += 1;
  }
  const unique = `${trimmed} (${suffix})`;
  usedNames.add(unique.toLowerCase());
  return unique;
}

/**
 * Topologically orders component definitions so nested child components are always
 * created before parent components that contain ComponentInstanceNode references to them.
 */
function sortComponentsTopologically(
  components: readonly ComponentDefinition[],
): ComponentDefinition[] {
  const byId = new Map(components.map((item) => [item.id, item]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: ComponentDefinition[] = [];

  const visit = (id: string) => {
    if (visited.has(id) || visiting.has(id)) return;
    const comp = byId.get(id);
    if (!comp) return;
    visiting.add(id);
    for (const node of comp.document.nodes) {
      if (node.type === 'component-instance' && byId.has(node.componentId)) {
        visit(node.componentId);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(comp);
  };

  for (const comp of components) {
    visit(comp.id);
  }
  return ordered;
}

/**
 * Returns the valid apply actions for a given template package content and primary kind.
 */
export function getAvailableTemplateApplyModes(
  content: TemplatePackageContent,
  primaryKind: TemplateKind,
  hasSelectedCanvasNode = false,
): readonly TemplateApplyModeOption[] {
  const hasPages = (content.pages?.length ?? 0) > 0;
  const hasComponents = (content.components?.length ?? 0) > 0;
  const hasNodes = (content.nodes?.length ?? 0) > 0;
  const hasMotion =
    (content.animations?.length ?? 0) > 0 ||
    (content.stateMachines?.length ?? 0) > 0 ||
    (content.rigs?.length ?? 0) > 0;
  const hasLogic = (content.logicGraphs?.length ?? 0) > 0;

  const options: TemplateApplyModeOption[] = [];

  if (primaryKind === 'bundle') {
    options.push({
      mode: 'bundle',
      label: 'Apply Complete Bundle',
      description: 'Restores all pages, components, nodes, motion, rigs, and logic with fresh IDs.',
      recommended: true,
    });
  }

  if (hasPages) {
    options.push({
      mode: 'page',
      label: (content.pages?.length ?? 0) > 1 ? 'Open Pages in Project' : 'Open Page on Canvas',
      description: 'Creates a new page with unique route, components, animations, rigs, and logic.',
      recommended: primaryKind === 'page',
    });
  }

  if (hasComponents) {
    options.push({
      mode: 'component-with-instance',
      label: 'Add to Rack & Place Instance',
      description: 'Adds Master Component(s) to Component Rack and places a linked instance on Canvas.',
      recommended: primaryKind === 'component',
    });
    options.push({
      mode: 'component-rack',
      label: 'Add to Component Rack Only',
      description: 'Imports Master Component(s) and dependencies into Component Rack without placing an instance.',
      recommended: false,
    });
  }

  if (hasNodes || (primaryKind === 'node' && hasLogic)) {
    options.push({
      mode: 'nodes',
      label: hasNodes ? 'Insert Nodes onto Canvas' : 'Insert Node Logic Graph',
      description: 'Inserts native layers, dependencies, motion, and logic onto the active page.',
      recommended: primaryKind === 'node',
    });
  }

  if (hasMotion) {
    options.push({
      mode: 'animation',
      label: hasSelectedCanvasNode ? 'Apply Motion to Selected Layer' : 'Apply Motion to Active Page',
      description: hasSelectedCanvasNode
        ? 'Imports animation clips, state machines, and rigs, retargeting tracks to the selected layer.'
        : 'Imports animation clips, state machines, and rigs onto the active page.',
      recommended: primaryKind === 'animation',
    });
  }

  if (options.length === 0) {
    options.push({
      mode: 'bundle',
      label: 'Apply Template',
      description: 'Imports available template items into the current project.',
      recommended: true,
    });
  }

  if (!options.some((item) => item.recommended)) {
    options[0] = { ...options[0], recommended: true };
  }

  return options;
}

function resolveApplyMode(
  requested: TemplateApplyMode | undefined,
  content: TemplatePackageContent,
  primaryKind: TemplateKind,
): ResolvedTemplateApplyMode {
  if (requested && requested !== 'auto') return requested;
  const available = getAvailableTemplateApplyModes(content, primaryKind, false);
  const recommended = available.find((item) => item.recommended) ?? available[0];
  return recommended ? recommended.mode : 'bundle';
}

function remapNodesCollection(
  sourceNodes: readonly DesignNode[],
  allocateId: (prefix: string) => string,
  nodeIdMap: Record<string, string>,
  componentIdMap: Record<string, string>,
  assetIdMap: Record<string, string>,
  existingProjectComponentIds: ReadonlySet<string>,
): DesignNode[] {
  // Pass 1: allocate fresh IDs for every node
  for (const node of sourceNodes) {
    if (!nodeIdMap[node.id]) {
      nodeIdMap[node.id] = allocateId(`node-${node.type}`);
    }
  }
  const remappedSet = new Set(Object.values(nodeIdMap));

  // Pass 2: clone & rewrite all internal node/component/asset references
  return sourceNodes.map((node) => {
    const cloned = structuredClone(node);
    cloned.id = nodeIdMap[node.id];

    if (cloned.parentId) {
      const mappedParent = nodeIdMap[cloned.parentId];
      if (mappedParent && mappedParent !== cloned.id && remappedSet.has(mappedParent)) {
        cloned.parentId = mappedParent;
      } else {
        delete cloned.parentId;
      }
    }

    if (cloned.clipMaskBaseId) {
      const mappedMask = nodeIdMap[cloned.clipMaskBaseId];
      if (mappedMask && mappedMask !== cloned.id && remappedSet.has(mappedMask)) {
        cloned.clipMaskBaseId = mappedMask;
      } else {
        delete cloned.clipMaskBaseId;
      }
    }

    if (cloned.type === 'component-instance') {
      const mappedCompId = componentIdMap[cloned.componentId];
      if (mappedCompId) {
        cloned.componentId = mappedCompId;
      } else if (!existingProjectComponentIds.has(cloned.componentId)) {
        // Leave as-is only if it exists; otherwise callers will validate cleanly.
        cloned.componentId = componentIdMap[cloned.componentId] ?? cloned.componentId;
      }
    }

    if (cloned.type === 'image' && cloned.assetId) {
      cloned.assetId = assetIdMap[cloned.assetId] ?? cloned.assetId;
    }

    return remapNodeMediaFillAssetIds(cloned, assetIdMap);
  });
}

function offsetNodesForCanvasPlacement(
  nodes: DesignNode[],
  activeDoc: FolioDocument,
  staggerIndex: number,
): void {
  if (nodes.length === 0) return;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + Math.max(1, node.width));
    maxY = Math.max(maxY, node.y + Math.max(1, node.height));
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const stagger = (staggerIndex % 5) * 24;

  const isMostlyOutside =
    maxX < 24 || minX > activeDoc.width - 24 || maxY < 24 || minY > activeDoc.height - 24;

  let dx = stagger;
  let dy = stagger;
  if (isMostlyOutside) {
    const targetX = Math.max(24, Math.round((activeDoc.width - contentW) / 2) + stagger);
    const targetY = Math.max(24, Math.round((activeDoc.height - contentH) / 2) + stagger);
    dx = targetX - minX;
    dy = targetY - minY;
  }

  if (dx === 0 && dy === 0) return;
  for (const node of nodes) {
    node.x = Math.round(node.x + dx);
    node.y = Math.round(node.y + dy);
  }
}

function remapRigDefinition(
  sourceRig: RigDefinition,
  allocateId: (prefix: string) => string,
  rigIdMap: Record<string, string>,
  boneIdMap: Record<string, string>,
  resolveTargetNodeId: (oldNodeId: string) => string | null,
  now: string,
  warnings: string[],
): RigDefinition {
  const cloned = structuredClone(sourceRig);
  const newRigId = allocateId('rig');
  rigIdMap[sourceRig.id] = newRigId;
  cloned.id = newRigId;

  const localBoneMap: Record<string, string> = {};
  for (const bone of cloned.bones) {
    const newBoneId = allocateId('bone');
    localBoneMap[bone.id] = newBoneId;
    boneIdMap[bone.id] = newBoneId;
  }

  cloned.rootBoneId = localBoneMap[cloned.rootBoneId] ?? cloned.bones[0]?.id ?? cloned.rootBoneId;
  cloned.bones = cloned.bones.map((bone) => ({
    ...bone,
    id: localBoneMap[bone.id] ?? bone.id,
    parentBoneId: bone.parentBoneId ? (localBoneMap[bone.parentBoneId] ?? null) : null,
  }));

  let droppedBindings = 0;
  cloned.bindings = cloned.bindings
    .map((binding) => {
      const mappedNodeId = resolveTargetNodeId(binding.targetNodeId);
      const mappedBoneId = localBoneMap[binding.boneId];
      if (!mappedNodeId || !mappedBoneId) {
        droppedBindings += 1;
        return null;
      }
      return {
        ...binding,
        id: allocateId('bind'),
        boneId: mappedBoneId,
        targetNodeId: mappedNodeId,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  if (droppedBindings > 0) {
    warnings.push(
      `Rig "${cloned.name}" omitted ${droppedBindings} binding${droppedBindings === 1 ? '' : 's'} whose target layer was not present on the canvas.`,
    );
  }

  cloned.createdAt = now;
  cloned.updatedAt = now;
  return cloned;
}

function remapAnimationClip(
  sourceClip: AnimationClip,
  targetPageId: string,
  allocateId: (prefix: string) => string,
  clipIdMap: Record<string, string>,
  rigIdMap: Record<string, string>,
  boneIdMap: Record<string, string>,
  resolveTargetNodeId: (oldNodeId: string) => string | null,
  now: string,
  warnings: string[],
): AnimationClip {
  const cloned = structuredClone(sourceClip);
  const newClipId = allocateId('clip');
  clipIdMap[sourceClip.id] = newClipId;
  cloned.id = newClipId;
  cloned.pageId = targetPageId;

  let droppedTracks = 0;
  const seenNodeProperty = new Set<string>();
  cloned.tracks = cloned.tracks
    .map((track) => {
      const mappedTargetId = resolveTargetNodeId(track.targetNodeId);
      if (!mappedTargetId) {
        droppedTracks += 1;
        return null;
      }
      const dedupeKey = `${mappedTargetId}::${track.property}`;
      if (seenNodeProperty.has(dedupeKey)) {
        return null;
      }
      seenNodeProperty.add(dedupeKey);
      return {
        ...track,
        id: allocateId('trk'),
        targetNodeId: mappedTargetId,
        keyframes: track.keyframes.map((kf) => ({
          ...kf,
          id: allocateId('kf'),
        })),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  if (Array.isArray(cloned.motionPaths)) {
    const remappedPaths = cloned.motionPaths
      .map((mp) => {
        const mappedTargetId = resolveTargetNodeId(mp.targetNodeId);
        if (!mappedTargetId) return null;
        const mappedSourcePathId = mp.sourcePathNodeId
          ? resolveTargetNodeId(mp.sourcePathNodeId) ?? undefined
          : undefined;
        const nextPath = {
          ...mp,
          id: allocateId('mpath'),
          targetNodeId: mappedTargetId,
        };
        if (mappedSourcePathId) {
          nextPath.sourcePathNodeId = mappedSourcePathId;
        } else {
          delete nextPath.sourcePathNodeId;
        }
        return nextPath;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (remappedPaths.length > 0) {
      cloned.motionPaths = remappedPaths;
    } else {
      delete cloned.motionPaths;
    }
  }

  if (Array.isArray(cloned.boneTracks)) {
    const remappedBoneTracks = cloned.boneTracks
      .map((bt) => {
        const mappedRigId = rigIdMap[bt.rigId];
        const mappedBoneId = boneIdMap[bt.boneId];
        if (!mappedRigId || !mappedBoneId) return null;
        return {
          ...bt,
          id: allocateId('btrk'),
          rigId: mappedRigId,
          boneId: mappedBoneId,
          keyframes: bt.keyframes.map((kf) => ({
            ...kf,
            id: allocateId('bkf'),
          })),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (remappedBoneTracks.length > 0) {
      cloned.boneTracks = remappedBoneTracks;
    } else {
      delete cloned.boneTracks;
    }
  }

  if (droppedTracks > 0) {
    warnings.push(
      `Animation "${cloned.name}" omitted ${droppedTracks} track${droppedTracks === 1 ? '' : 's'} with no matching target layer.`,
    );
  }

  cloned.createdAt = now;
  cloned.updatedAt = now;
  return cloned;
}

function remapStateMachine(
  sourceMachine: AnimationStateMachine,
  targetPageId: string,
  allocateId: (prefix: string) => string,
  smIdMap: Record<string, string>,
  clipIdMap: Record<string, string>,
  now: string,
): AnimationStateMachine {
  const cloned = structuredClone(sourceMachine);
  const newSmId = allocateId('sm');
  smIdMap[sourceMachine.id] = newSmId;
  cloned.id = newSmId;
  cloned.pageId = targetPageId;

  const stateIdMap: Record<string, string> = {};
  for (const state of cloned.states) {
    stateIdMap[state.id] = allocateId('st');
  }
  const paramIdMap: Record<string, string> = {};
  for (const param of cloned.parameters) {
    paramIdMap[param.id] = allocateId('smp');
  }

  cloned.parameters = cloned.parameters.map((param) => ({
    ...param,
    id: paramIdMap[param.id] ?? param.id,
  }));
  cloned.defaultStateId = stateIdMap[cloned.defaultStateId] ?? cloned.states[0]?.id ?? cloned.defaultStateId;
  cloned.states = cloned.states.map((state) => ({
    ...state,
    id: stateIdMap[state.id] ?? state.id,
    clipId: state.clipId ? (clipIdMap[state.clipId] ?? null) : null,
  }));
  cloned.transitions = cloned.transitions.map((transition) => ({
    ...transition,
    id: allocateId('smt'),
    fromStateId:
      transition.fromStateId === '__any__'
        ? '__any__'
        : (stateIdMap[transition.fromStateId] ?? transition.fromStateId),
    toStateId:
      transition.toStateId === '__exit__'
        ? '__exit__'
        : (stateIdMap[transition.toStateId] ?? transition.toStateId),
    conditions: transition.conditions.map((cond) => ({
      ...cond,
      id: allocateId('smc'),
      parameterId: paramIdMap[cond.parameterId] ?? cond.parameterId,
    })),
  }));
  cloned.createdAt = now;
  cloned.updatedAt = now;
  return cloned;
}

function remapLogicGraph(
  sourceGraph: LogicGraph,
  allocateId: (prefix: string) => string,
  idMap: {
    pages: Record<string, string>;
    nodes: Record<string, string>;
    components: Record<string, string>;
    animations: Record<string, string>;
    stateMachines: Record<string, string>;
    logicGraphs: Record<string, string>;
    routes: Record<string, string>;
  },
  fallbackPageId: string,
  retargetNodeId: string | null,
  now: string,
): LogicGraph {
  const cloned = sanitizeLogicGraphNetworkSecrets(structuredClone(sourceGraph));
  const newGraphId = allocateId('lg');
  idMap.logicGraphs[sourceGraph.id] = newGraphId;
  cloned.id = newGraphId;

  if (cloned.scope === 'component') {
    if (cloned.targetId && idMap.components[cloned.targetId]) {
      cloned.targetId = idMap.components[cloned.targetId];
    }
  } else if (cloned.scope === 'page') {
    cloned.targetId = (cloned.targetId && idMap.pages[cloned.targetId]) || fallbackPageId;
  }

  const logicNodeIdMap: Record<string, string> = {};
  for (const node of cloned.nodes) {
    logicNodeIdMap[node.id] = allocateId('ln');
  }

  cloned.nodes = cloned.nodes.map((node) => {
    const nextData: Record<string, string | number | boolean | null> = node.data
      ? { ...node.data }
      : {};
    if (typeof nextData.targetNodeId === 'string' && nextData.targetNodeId.trim().length > 0) {
      nextData.targetNodeId =
        idMap.nodes[nextData.targetNodeId] ??
        retargetNodeId ??
        nextData.targetNodeId;
    }
    if (typeof nextData.componentId === 'string' && idMap.components[nextData.componentId]) {
      nextData.componentId = idMap.components[nextData.componentId];
    }
    if (typeof nextData.animationId === 'string' && idMap.animations[nextData.animationId]) {
      nextData.animationId = idMap.animations[nextData.animationId];
    }
    if (typeof nextData.clipId === 'string' && idMap.animations[nextData.clipId]) {
      nextData.clipId = idMap.animations[nextData.clipId];
    }
    if (typeof nextData.stateMachineId === 'string' && idMap.stateMachines[nextData.stateMachineId]) {
      nextData.stateMachineId = idMap.stateMachines[nextData.stateMachineId];
    }
    if (typeof nextData.route === 'string' && idMap.routes[nextData.route]) {
      nextData.route = idMap.routes[nextData.route];
    }
    return {
      ...node,
      id: logicNodeIdMap[node.id] ?? node.id,
      data: nextData,
    };
  });

  cloned.connections = cloned.connections.map((conn) => ({
    ...conn,
    id: allocateId('lc'),
    sourceNodeId: logicNodeIdMap[conn.sourceNodeId] ?? conn.sourceNodeId,
    targetNodeId: logicNodeIdMap[conn.targetNodeId] ?? conn.targetNodeId,
  }));

  if (Array.isArray(cloned.frames)) {
    cloned.frames = cloned.frames.map((frame) => {
      const nextFrameId = allocateId('lf');
      const nextChildNodeIds = frame.childNodeIds.map((id) => logicNodeIdMap[id] ?? id);
      const nextExposedParams = frame.exposedParams?.map((param) => ({
        ...param,
        nodeId: logicNodeIdMap[param.nodeId] ?? param.nodeId,
      }));
      const nextBakedData = frame.bakedData
        ? {
            ...frame.bakedData,
            exposedInputs: frame.bakedData.exposedInputs.map((input) => ({
              ...input,
              targetNodeId: logicNodeIdMap[input.targetNodeId] ?? input.targetNodeId,
            })),
            exposedOutputs: frame.bakedData.exposedOutputs.map((output) => ({
              ...output,
              sourceNodeId: logicNodeIdMap[output.sourceNodeId] ?? output.sourceNodeId,
            })),
            exposedParams: frame.bakedData.exposedParams.map((param) => ({
              ...param,
              nodeId: logicNodeIdMap[param.nodeId] ?? param.nodeId,
            })),
            compiledPlan: {
              ...frame.bakedData.compiledPlan,
              internalNodeIds: frame.bakedData.compiledPlan.internalNodeIds.map(
                (id) => logicNodeIdMap[id] ?? id,
              ),
              entryRoutes: Object.fromEntries(
                Object.entries(frame.bakedData.compiledPlan.entryRoutes).map(([key, route]) => [
                  key,
                  {
                    ...route,
                    targetNodeId: logicNodeIdMap[route.targetNodeId] ?? route.targetNodeId,
                  },
                ]),
              ),
              steps: frame.bakedData.compiledPlan.steps.map((step) => ({
                ...step,
                nodeId: logicNodeIdMap[step.nodeId] ?? step.nodeId,
                nextByPort: Object.fromEntries(
                  Object.entries(step.nextByPort).map(([port, edges]) => [
                    port,
                    edges.map((edge) => ({
                      ...edge,
                      targetNodeId: logicNodeIdMap[edge.targetNodeId] ?? edge.targetNodeId,
                    })),
                  ]),
                ),
                dataInputs: Object.fromEntries(
                  Object.entries(step.dataInputs).map(([port, input]) => [
                    port,
                    {
                      ...input,
                      sourceNodeId: logicNodeIdMap[input.sourceNodeId] ?? input.sourceNodeId,
                    },
                  ]),
                ),
              })),
            },
          }
        : undefined;
      return {
        ...frame,
        id: nextFrameId,
        childNodeIds: nextChildNodeIds,
        ...(nextExposedParams ? { exposedParams: nextExposedParams } : {}),
        ...(nextBakedData ? { bakedData: nextBakedData } : {}),
      };
    });
  }

  cloned.createdAt = now;
  cloned.updatedAt = now;
  return cloned;
}

/**
 * Pure, framework-independent Template Apply Engine.
 * Builds a collision-free, ID-remapped, validation-safe plan for applying any Universal
 * Template Package V1 into a live FolioProject through FOLIO's Native Command Engine.
 * Never mutates the source project or stored template package.
 */
export function buildTemplateApplyPlan(
  project: FolioProject,
  source: TemplatePackageRecord | TemplatePackageContent,
  options: TemplateApplyOptions = {},
): TemplateApplyPlan {
  const content: TemplatePackageContent = isTemplateRecord(source)
    ? source.draft.content
    : source;
  const primaryKind: TemplateKind = isTemplateRecord(source)
    ? source.draft.metadata.kind
    : content.pages?.length
      ? 'page'
      : content.components?.length
        ? 'component'
        : content.nodes?.length
          ? 'node'
          : 'animation';
  const templateName = isTemplateRecord(source) ? source.draft.metadata.name : 'Template';

  const now = options.now ?? new Date().toISOString();
  const activePage =
    project.pages.find((p) => p.id === (options.activePageId ?? project.activePageId)) ??
    project.pages[0];
  if (!activePage) {
    throw new Error('Cannot apply a template into a project with no pages.');
  }

  const resolvedMode = resolveApplyMode(options.mode, content, primaryKind);
  const usedIds = collectExistingProjectIds(project);
  const allocateId = createUniqueIdAllocator(usedIds, options.createId ?? defaultCreateId);
  const usedRoutes = new Set(project.pages.map((p) => p.route));
  const usedComponentNames = new Set(project.components.map((c) => c.name.trim().toLowerCase()));
  const existingProjectComponentIds = new Set(project.components.map((c) => c.id));
  const activeDocNodeIds = new Set(activePage.document.nodes.map((n) => n.id));

  const warnings: string[] = [];
  const pageIdMap: Record<string, string> = {};
  const documentIdMap: Record<string, string> = {};
  const nodeIdMap: Record<string, string> = {};
  const componentIdMap: Record<string, string> = {};
  const rigIdMap: Record<string, string> = {};
  const boneIdMap: Record<string, string> = {};
  const animationIdMap: Record<string, string> = {};
  const stateMachineIdMap: Record<string, string> = {};
  const logicGraphIdMap: Record<string, string> = {};
  const assetIdMap: Record<string, string> = {};
  const routeMap: Record<string, string> = {};

  // 1. Deduplicate or allocate fresh IDs for Assets
  const assetsToUpsert: AssetReference[] = [];
  for (const templateAsset of content.assets ?? []) {
    const existingMatch = project.assets.find(
      (item) =>
        (templateAsset.sha256 && item.sha256 === templateAsset.sha256) ||
        (item.kind === templateAsset.kind &&
          item.mimeType === templateAsset.mimeType &&
          item.source === templateAsset.source),
    );
    if (existingMatch) {
      assetIdMap[templateAsset.id] = existingMatch.id;
      continue;
    }
    const newAssetId = allocateId('asset');
    assetIdMap[templateAsset.id] = newAssetId;
    assetsToUpsert.push({
      ...structuredClone(templateAsset),
      id: newAssetId,
      createdAt: now,
    });
  }

  // 2. Topologically import Components (whenever applying page, component-*, nodes, or bundle)
  const componentsToCreate: ComponentDefinition[] = [];
  const shouldImportComponents =
    resolvedMode === 'page' ||
    resolvedMode === 'component-rack' ||
    resolvedMode === 'component-with-instance' ||
    resolvedMode === 'nodes' ||
    resolvedMode === 'bundle';

  const sourceComponents = content.components ?? [];
  const primarySourceComponentId = sourceComponents[0]?.id ?? null;

  if (shouldImportComponents && sourceComponents.length > 0) {
    const sortedComponents = sortComponentsTopologically(sourceComponents);
    // Pre-allocate component IDs so nested references resolve cleanly regardless of order
    for (const comp of sortedComponents) {
      componentIdMap[comp.id] = allocateId('comp');
    }

    for (const comp of sortedComponents) {
      const cloned = structuredClone(comp);
      const newCompId = componentIdMap[comp.id];
      const newDocId = allocateId('doc-comp');
      documentIdMap[comp.document.id] = newDocId;

      const localNodeIdMap: Record<string, string> = {};
      const remappedCompNodes = remapNodesCollection(
        cloned.document.nodes,
        allocateId,
        localNodeIdMap,
        componentIdMap,
        assetIdMap,
        existingProjectComponentIds,
      );
      Object.assign(nodeIdMap, localNodeIdMap);

      const localRigIdMap: Record<string, string> = {};
      const localBoneIdMap: Record<string, string> = {};
      const remappedCompRigs = (cloned.document.rigs ?? []).map((rig) =>
        remapRigDefinition(
          rig,
          allocateId,
          localRigIdMap,
          localBoneIdMap,
          (oldId) => localNodeIdMap[oldId] ?? null,
          now,
          warnings,
        ),
      );
      Object.assign(rigIdMap, localRigIdMap);
      Object.assign(boneIdMap, localBoneIdMap);

      const localClipIdMap: Record<string, string> = {};
      const remappedCompClips = (cloned.animations ?? []).map((clip) =>
        remapAnimationClip(
          clip,
          'component',
          allocateId,
          localClipIdMap,
          localRigIdMap,
          localBoneIdMap,
          (oldId) => localNodeIdMap[oldId] ?? null,
          now,
          warnings,
        ),
      );
      Object.assign(animationIdMap, localClipIdMap);

      const localSmIdMap: Record<string, string> = {};
      const remappedCompSms = (cloned.stateMachines ?? []).map((sm) =>
        remapStateMachine(sm, 'component', allocateId, localSmIdMap, localClipIdMap, now),
      );
      Object.assign(stateMachineIdMap, localSmIdMap);

      const nextComponent: ComponentDefinition = {
        ...cloned,
        id: newCompId,
        name: allocateUniqueDisplayName(cloned.name, usedComponentNames),
        ...(cloned.scope === 'local' && options.activeApplicationId
          ? { applicationId: options.activeApplicationId }
          : {}),
        document: {
          ...cloned.document,
          id: newDocId,
          nodes: remappedCompNodes,
          ...(remappedCompRigs.length > 0 ? { rigs: remappedCompRigs } : {}),
        },
        ...(remappedCompClips.length > 0 ? { animations: remappedCompClips } : {}),
        ...(remappedCompSms.length > 0 ? { stateMachines: remappedCompSms } : {}),
        createdAt: now,
        updatedAt: now,
      };
      componentsToCreate.push(nextComponent);
    }
  }

  // 3. Pages (for page & bundle modes)
  const pagesToCreate: FolioPage[] = [];
  let activatePageId: string | null = null;
  if ((resolvedMode === 'page' || resolvedMode === 'bundle') && (content.pages?.length ?? 0) > 0) {
    for (const sourcePage of content.pages ?? []) {
      const clonedPage = structuredClone(sourcePage);
      const newPageId = allocateId('page');
      const newDocId = allocateId('doc');
      const newRoute = allocateUniqueRoute(clonedPage.route, clonedPage.name, usedRoutes);

      pageIdMap[sourcePage.id] = newPageId;
      documentIdMap[sourcePage.document.id] = newDocId;
      routeMap[sourcePage.route] = newRoute;

      const pageLocalNodeMap: Record<string, string> = {};
      const remappedNodes = remapNodesCollection(
        clonedPage.document.nodes,
        allocateId,
        pageLocalNodeMap,
        componentIdMap,
        assetIdMap,
        existingProjectComponentIds,
      );
      Object.assign(nodeIdMap, pageLocalNodeMap);

      const remappedPageRigs = (clonedPage.document.rigs ?? []).map((rig) =>
        remapRigDefinition(
          rig,
          allocateId,
          rigIdMap,
          boneIdMap,
          (oldId) => pageLocalNodeMap[oldId] ?? null,
          now,
          warnings,
        ),
      );

      const nextPage: FolioPage = {
        ...clonedPage,
        id: newPageId,
        route: newRoute,
        ...(project.applications && project.applications.length > 0 && options.activeApplicationId
          ? { applicationId: options.activeApplicationId }
          : {}),
        document: {
          ...clonedPage.document,
          id: newDocId,
          nodes: remappedNodes,
          ...(remappedPageRigs.length > 0 ? { rigs: remappedPageRigs } : {}),
        },
      };
      pagesToCreate.push(nextPage);
    }
    activatePageId = pagesToCreate[0]?.id ?? null;
  }

  const targetPageIdForCanvasOps = activatePageId ?? activePage.id;

  // 4. Canvas Nodes or Linked Component Instance
  const nodesToCreate: DesignNode[] = [];
  const selectNodeIds: string[] = [];
  const staggerIndex = options.insertOffsetIndex ?? 0;

  if (resolvedMode === 'component-with-instance' && primarySourceComponentId) {
    const newPrimaryCompId = componentIdMap[primarySourceComponentId];
    const primaryComp = componentsToCreate.find((c) => c.id === newPrimaryCompId);
    if (primaryComp) {
      const x = Math.max(
        24,
        Math.round((activePage.document.width - primaryComp.document.width) / 2) +
          (staggerIndex % 5) * 24,
      );
      const y = Math.max(
        24,
        Math.round((activePage.document.height - primaryComp.document.height) / 2) +
          (staggerIndex % 5) * 24,
      );
      const instance = createComponentInstance(primaryComp, x, y);
      instance.id = allocateId('inst');
      nodesToCreate.push(instance);
      selectNodeIds.push(instance.id);
    }
  } else if (
    (resolvedMode === 'nodes' || resolvedMode === 'bundle') &&
    (content.nodes?.length ?? 0) > 0
  ) {
    const remappedNodes = remapNodesCollection(
      content.nodes ?? [],
      allocateId,
      nodeIdMap,
      componentIdMap,
      assetIdMap,
      existingProjectComponentIds,
    );
    const placementDoc = pagesToCreate[0]?.document ?? activePage.document;
    offsetNodesForCanvasPlacement(remappedNodes, placementDoc, staggerIndex);
    nodesToCreate.push(...remappedNodes);
    const rootInsertedIds = remappedNodes
      .filter((node) => !node.parentId)
      .map((node) => node.id);
    selectNodeIds.push(...(rootInsertedIds.length > 0 ? rootInsertedIds : [remappedNodes[0].id]));
  }

  // Determine optional retarget node when applying standalone animation/rig/SM onto an existing object
  const explicitTargetNodeId =
    options.targetNodeId && activeDocNodeIds.has(options.targetNodeId)
      ? options.targetNodeId
      : options.selectedNodeIds?.find((id) => activeDocNodeIds.has(id)) ?? null;
  const allowTargetRetarget = resolvedMode === 'animation' && explicitTargetNodeId !== null;

  const resolveCanvasTargetNodeId = (oldNodeId: string): string | null => {
    if (nodeIdMap[oldNodeId]) return nodeIdMap[oldNodeId];
    if (allowTargetRetarget && explicitTargetNodeId) return explicitTargetNodeId;
    if (activeDocNodeIds.has(oldNodeId)) return oldNodeId;
    return null;
  };

  // 5. Standalone Rigs (for nodes, animation, or bundle modes)
  const rigsToCreate: RigDefinition[] = [];
  if (
    (resolvedMode === 'nodes' || resolvedMode === 'animation' || resolvedMode === 'bundle') &&
    (content.rigs?.length ?? 0) > 0
  ) {
    for (const sourceRig of content.rigs ?? []) {
      rigsToCreate.push(
        remapRigDefinition(
          sourceRig,
          allocateId,
          rigIdMap,
          boneIdMap,
          resolveCanvasTargetNodeId,
          now,
          warnings,
        ),
      );
    }
  }

  // 6. Page/Standalone Animations
  const animationsToCreate: AnimationClip[] = [];
  if (
    (resolvedMode === 'page' ||
      resolvedMode === 'nodes' ||
      resolvedMode === 'animation' ||
      resolvedMode === 'bundle') &&
    (content.animations?.length ?? 0) > 0
  ) {
    for (const sourceClip of content.animations ?? []) {
      const mappedPageId =
        (sourceClip.pageId && pageIdMap[sourceClip.pageId]) || targetPageIdForCanvasOps;
      const remappedClip = remapAnimationClip(
        sourceClip,
        mappedPageId,
        allocateId,
        animationIdMap,
        rigIdMap,
        boneIdMap,
        resolveCanvasTargetNodeId,
        now,
        warnings,
      );
      animationsToCreate.push(remappedClip);
    }
  }

  // 7. Page/Standalone State Machines
  const stateMachinesToCreate: AnimationStateMachine[] = [];
  if (
    (resolvedMode === 'page' ||
      resolvedMode === 'nodes' ||
      resolvedMode === 'animation' ||
      resolvedMode === 'bundle') &&
    (content.stateMachines?.length ?? 0) > 0
  ) {
    for (const sourceSm of content.stateMachines ?? []) {
      const mappedPageId =
        (sourceSm.pageId && pageIdMap[sourceSm.pageId]) || targetPageIdForCanvasOps;
      stateMachinesToCreate.push(
        remapStateMachine(
          sourceSm,
          mappedPageId,
          allocateId,
          stateMachineIdMap,
          animationIdMap,
          now,
        ),
      );
    }
  }

  // 8. Logic Graphs
  const logicGraphsToCreate: LogicGraph[] = [];
  if (resolvedMode !== 'animation' && (content.logicGraphs?.length ?? 0) > 0) {
    for (const sourceGraph of content.logicGraphs ?? []) {
      if (
        sourceGraph.scope === 'component' &&
        sourceGraph.targetId &&
        !componentIdMap[sourceGraph.targetId]
      ) {
        continue;
      }
      if (
        (resolvedMode === 'component-rack' || resolvedMode === 'component-with-instance') &&
        sourceGraph.scope !== 'component'
      ) {
        continue;
      }
      logicGraphsToCreate.push(
        remapLogicGraph(
          sourceGraph,
          allocateId,
          {
            pages: pageIdMap,
            nodes: nodeIdMap,
            components: componentIdMap,
            animations: animationIdMap,
            stateMachines: stateMachineIdMap,
            logicGraphs: logicGraphIdMap,
            routes: routeMap,
          },
          targetPageIdForCanvasOps,
          allowTargetRetarget ? explicitTargetNodeId : null,
          now,
        ),
      );
    }
  }

  const parts: string[] = [];
  if (pagesToCreate.length > 0) {
    parts.push(`${pagesToCreate.length} ${pagesToCreate.length === 1 ? 'page' : 'pages'}`);
  }
  if (componentsToCreate.length > 0) {
    parts.push(
      `${componentsToCreate.length} ${componentsToCreate.length === 1 ? 'component' : 'components'}`,
    );
  }
  if (nodesToCreate.length > 0) {
    parts.push(`${nodesToCreate.length} ${nodesToCreate.length === 1 ? 'layer' : 'layers'}`);
  }
  if (animationsToCreate.length > 0) {
    parts.push(
      `${animationsToCreate.length} ${animationsToCreate.length === 1 ? 'animation' : 'animations'}`,
    );
  }
  if (stateMachinesToCreate.length > 0) {
    parts.push(
      `${stateMachinesToCreate.length} ${stateMachinesToCreate.length === 1 ? 'state machine' : 'state machines'}`,
    );
  }
  if (rigsToCreate.length > 0) {
    parts.push(`${rigsToCreate.length} ${rigsToCreate.length === 1 ? 'rig' : 'rigs'}`);
  }
  if (logicGraphsToCreate.length > 0) {
    parts.push(
      `${logicGraphsToCreate.length} ${logicGraphsToCreate.length === 1 ? 'logic graph' : 'logic graphs'}`,
    );
  }

  const summary =
    parts.length > 0
      ? `Applied "${templateName}" (${parts.join(' · ')}).`
      : `Applied "${templateName}".`;

  return {
    resolvedMode,
    assetsToUpsert,
    componentsToCreate,
    pagesToCreate,
    activatePageId,
    targetPageIdForCanvasOps,
    nodesToCreate,
    rigsToCreate,
    animationsToCreate,
    stateMachinesToCreate,
    logicGraphsToCreate,
    selectNodeIds,
    warnings,
    idMap: {
      pages: pageIdMap,
      documents: documentIdMap,
      nodes: nodeIdMap,
      components: componentIdMap,
      rigs: rigIdMap,
      bones: boneIdMap,
      animations: animationIdMap,
      stateMachines: stateMachineIdMap,
      logicGraphs: logicGraphIdMap,
      assets: assetIdMap,
    },
    summary,
  };
}
