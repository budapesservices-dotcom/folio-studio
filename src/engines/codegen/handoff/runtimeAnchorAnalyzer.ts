import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  FolioProject,
} from '../../../core/document/types';
import {
  collectPageComponentInstanceAnimations,
  collectPageMorphNodeIds,
  collectPageTrimNodeIds,
} from '../../animation/codegen';
import { isSurface3DInteractiveActive } from '../../effects3d';
import { getApplicableGraphsForPage } from '../../prototype/runtime';
import {
  collectDynamicTransformTargets,
  collectDynamicVisibilityTargets,
  needsClipHostWrapper,
} from '../clipMaskCompiler';
import type { RuntimeAnchorAnalysis } from './types';

const FOLIO_ID_SELECTOR_PATTERN = /\[data-folio-id\s*=\s*["']([^"']+)["']\]/g;

function extractExtensionAnchorIds(project: FolioProject): Set<string> {
  const ids = new Set<string>();
  for (const mod of project.codeModules ?? []) {
    if (mod.targetNodeId) {
      ids.add(mod.targetNodeId);
    }
    if (mod.content) {
      let match: RegExpExecArray | null;
      FOLIO_ID_SELECTOR_PATTERN.lastIndex = 0;
      while ((match = FOLIO_ID_SELECTOR_PATTERN.exec(mod.content)) !== null) {
        if (match[1]) ids.add(match[1]);
      }
    }
  }
  return ids;
}

function addLogicGraphNodeReferences(
  graphs: ReturnType<typeof getApplicableGraphsForPage>,
  targetSet: Set<string>,
): void {
  for (const graph of graphs) {
    for (const logicNode of graph.nodes) {
      const data = logicNode.data as Record<string, unknown> | undefined;
      if (!data) continue;
      const singleKeys = ['targetNodeId', 'nodeId', 'sourceNodeId', 'elementId', 'anchorNodeId'];
      for (const key of singleKeys) {
        const val = data[key];
        if (typeof val === 'string' && val.trim().length > 0) {
          targetSet.add(val.trim());
        }
      }
      const listKeys = ['targetNodeIds', 'nodeIds'];
      for (const key of listKeys) {
        const val = data[key];
        if (Array.isArray(val)) {
          for (const item of val) {
            if (typeof item === 'string' && item.trim().length > 0) {
              targetSet.add(item.trim());
            }
          }
        }
      }
    }
  }
}

function addClipTargets(clips: readonly AnimationClip[] | undefined, targetSet: Set<string>): void {
  for (const clip of clips ?? []) {
    for (const track of clip.tracks) {
      if (track.keyframes.length > 0) targetSet.add(track.targetNodeId);
    }
    for (const mp of clip.motionPaths ?? []) {
      if (mp.points.length >= 2) targetSet.add(mp.targetNodeId);
    }
  }
}

function addRigAndStateMachineNodeReferences(
  nodes: readonly DesignNode[],
  rigs: FolioPage['document']['rigs'],
  clips: readonly AnimationClip[] | undefined,
  stateMachines: FolioProject['stateMachines'],
  pageId: string | undefined,
  targetSet: Set<string>,
): void {
  for (const rig of rigs ?? []) {
    for (const binding of rig.bindings ?? []) {
      if (binding.targetNodeId) targetSet.add(binding.targetNodeId);
    }
    for (const binding of rig.pathSkinBindings ?? []) {
      if (binding.targetNodeId) targetSet.add(binding.targetNodeId);
    }
  }

  const clipsById = new Map((clips ?? []).map((clip) => [clip.id, clip]));
  for (const machine of stateMachines ?? []) {
    if (pageId && machine.pageId && machine.pageId !== pageId) continue;
    for (const state of machine.states) {
      if (!state.clipId) continue;
      const clip = clipsById.get(state.clipId);
      if (clip) addClipTargets([clip], targetSet);
    }
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (isSurface3DInteractiveActive(node.surface3d)) {
      targetSet.add(node.id);
    }
    if (node.clipMaskBaseId) {
      targetSet.add(node.id);
      targetSet.add(node.clipMaskBaseId);
    }
    if (node.type === 'component-instance' && byId.has(node.id)) {
      for (const existing of [...targetSet]) {
        if (existing.startsWith(`${node.id}::`) || existing.startsWith(`${node.id}__`)) {
          targetSet.add(node.id);
          break;
        }
      }
    }
  }
}

/**
 * Computes the exact set of node IDs on a page that MUST retain `data-folio-id`
 * in Clean Production mode so Node Logic, CSS Extensions, Morph/Trim animations,
 * Bone Rigs, State Machines, Clip Masks, and Interactive 3D keep 100% runtime parity.
 */
export function collectRequiredPageRuntimeAnchorIds(
  project: FolioProject,
  page: FolioPage,
): RuntimeAnchorAnalysis {
  const required = extractExtensionAnchorIds(project);
  const applicableGraphs = getApplicableGraphsForPage(project, page.id);
  addLogicGraphNodeReferences(applicableGraphs, required);

  for (const id of collectPageMorphNodeIds(project, page)) {
    required.add(id);
  }
  for (const id of collectPageTrimNodeIds(project, page)) {
    required.add(id);
  }

  const pageAnimations = (project.animations ?? []).filter(
    (clip) => !clip.pageId || clip.pageId === page.id,
  );
  const { scopedClips } = collectPageComponentInstanceAnimations(project, page);
  const allRigs = [
    ...(page.document.rigs ?? []),
    ...project.components.flatMap((c) => c.document.rigs ?? []),
  ];
  const dynamicTransforms = collectDynamicTransformTargets(
    applicableGraphs,
    [...pageAnimations, ...scopedClips],
    allRigs,
  );
  const dynamicVisibility = collectDynamicVisibilityTargets(applicableGraphs, project.components);

  for (const id of dynamicTransforms.ids) required.add(id);
  for (const id of dynamicVisibility.ids) required.add(id);
  if (dynamicTransforms.hasWildcard || dynamicVisibility.hasWildcard) {
    for (const node of page.document.nodes) {
      required.add(node.id);
    }
  }

  addClipTargets([...pageAnimations, ...scopedClips], required);

  addRigAndStateMachineNodeReferences(
    page.document.nodes,
    page.document.rigs,
    [...pageAnimations, ...scopedClips],
    project.stateMachines,
    page.id,
    required,
  );

  const byId = new Map(page.document.nodes.map((node) => [node.id, node]));
  for (const node of page.document.nodes) {
    if (
      needsClipHostWrapper(node, byId, {
        dynamicTransformTargets: dynamicTransforms,
        dynamicVisibilityTargets: dynamicVisibility,
        allNodes: page.document.nodes,
      })
    ) {
      required.add(node.id);
    }
  }

  return {
    requiredNodeIds: required,
    hasAnyDynamicAnchor: required.size > 0,
  };
}

/**
 * Computes the exact set of master component node IDs that MUST retain `data-folio-id`
 * in Clean Production mode for exported React components.
 */
export function collectRequiredComponentRuntimeAnchorIds(
  project: FolioProject,
  component: ComponentDefinition,
  supportsScopedLogic: boolean,
): RuntimeAnchorAnalysis {
  const required = extractExtensionAnchorIds(project);
  const compGraphs = (project.logicGraphs ?? []).filter(
    (graph) => graph.scope === 'component' && graph.targetId === component.id,
  );
  addLogicGraphNodeReferences(compGraphs, required);
  addClipTargets(component.animations, required);

  addRigAndStateMachineNodeReferences(
    component.document.nodes,
    component.document.rigs,
    component.animations,
    component.stateMachines,
    undefined,
    required,
  );

  if (supportsScopedLogic) {
    for (const id of [...required]) {
      const doubleColon = id.indexOf('::');
      if (doubleColon >= 0) {
        required.add(id.slice(doubleColon + 2));
      }
      const doubleUnderscore = id.indexOf('__');
      if (doubleUnderscore >= 0) {
        required.add(id.slice(doubleUnderscore + 2));
      }
    }
  }

  return {
    requiredNodeIds: required,
    hasAnyDynamicAnchor: required.size > 0,
  };
}
