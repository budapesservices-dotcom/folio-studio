import {
  FOLIO_FORMAT,
  FOLIO_FORMAT_VERSION,
  FOLIO_LEGACY_FORMAT_VERSION,
  type AnimationClip,
  type ComponentDefinition,
  type DesignNode,
  type DesignTokenCollection,
  type FolioDocument,
  type FolioProject,
  type FolioProjectV1,
} from './types';
import { STATE_MACHINE_LIMITS } from './stateMachineModel';
import { validateNodeTokenBindings } from './tokens';
import {
  isAnimationClipList,
  isCustomEasingPresetList,
  validateClipBoneTracksReferences,
} from './validation/animation';
import { validateScrollPinTargets } from './validation/scroll';
import { isAssetReference, isCodeModuleList } from './validation/assetsAndCode';
import {
  validateComponentCrossChecks,
  validateComponentGraphAcyclic,
  validateComponentInstanceReference,
  validatePageCrossChecks,
} from './validation/crossChecks';
import { isDesignTokenCollection } from './validation/layoutAndStyle';
import { isLogicFramePreset, isLogicGraph } from './validation/logic';
import {
  isComponentSlotsList,
  isComponentVariantsList,
  isAstDepthWithinLimit,
  isDocument,
  isValidatedDesignNode,
  MAX_AST_DEPTH,
} from './validation/nodesAndDocument';
import {
  deeplyFrozenObjects,
  isFiniteNumber,
  isRecord,
  isString,
  validatedFrozenAnimationsContext,
  validatedFrozenAssets,
  validatedFrozenCodeModules,
  validatedFrozenComponentsContext,
  validatedFrozenLogicGraphsContext,
  validatedFrozenProjects,
  validatedFrozenStateMachinesContext,
  validatedFrozenTokens,
} from './validation/primitives';
import {
  isAnimationStateMachineList,
  validateStateMachineScopeReferences,
} from './validation/stateMachine';

export {
  SEMANTIC_HTML_TAGS,
  freezeImmutableGraph,
  isDeeplyFrozenGraph,
  markValidatedFrozenProject,
} from './validation/primitives';
export {
  isBorderSideStyle,
  isBorderSidesConfig,
  isCornerRadiiConfig,
  isDesignTokenCollection,
  isNodeCssFilters,
  isNodeLayoutChildConfig,
  isNodeLayoutConfig,
  isNodeStateOverrides,
  isNodeSurface3D,
  isNodeTokenBindings,
  isNodeTransitionConfig,
  isResponsiveOverrides,
} from './validation/layoutAndStyle';
export { isAstDepthWithinLimit, isComponentSlotsList, isComponentVariantsList, MAX_AST_DEPTH } from './validation/nodesAndDocument';
export { isBonePathSkinBinding, isRigDefinition, isRigList } from './validation/rig';
export {
  isLogicFrame,
  isLogicFramePreset,
  isLogicGraph,
  isLogicNetworkSettings,
  isLogicVariableDefinition,
} from './validation/logic';
export { isCodeModuleList, isCodeModuleRecord } from './validation/assetsAndCode';
export {
  isAnimationClip,
  isAnimationClipList,
  isAnimationEasing,
  isCustomEasingPresetList,
  isSafeAnimationColorValue,
} from './validation/animation';
export { isScrollPinConfig, isScrollSceneTransitionConfig, isScrollTriggerConfig } from './validation/scroll';
export { isAnimationStateMachine, isAnimationStateMachineList } from './validation/stateMachine';
export { validateComponentGraphAcyclic } from './validation/crossChecks';

export interface ValidationResult {
  ok: boolean;
  project?: FolioProject;
  error?: string;
}

export interface LegacyValidationResult {
  ok: boolean;
  project?: FolioProjectV1;
  error?: string;
}

function isMetadata(value: unknown): value is FolioProject['metadata'] {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) && value.id.length > 0 &&
    isString(value.name) && value.name.trim().length > 0 &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

function validateEnvelope(input: unknown): string | null {
  if (!isRecord(input)) return 'The file does not contain a Folio project object.';
  if (input.format !== FOLIO_FORMAT) return 'This file is not a supported Folio project.';
  if (!isMetadata(input.metadata) || !isString(input.appVersion)) return 'Project metadata is incomplete or invalid.';
  return null;
}

function validateAnimationTrackNodeReferences(
  clip: AnimationClip,
  validNodeIds: ReadonlySet<string>,
  scopeLabel: string,
): string | null {
  for (const track of clip.tracks) {
    if (!validNodeIds.has(track.targetNodeId)) {
      return 'Animation clip "' + clip.name + '" track "' + track.id + '" references missing target node "' + track.targetNodeId + '" ' + scopeLabel + '.';
    }
  }
  return null;
}

export function validateProjectV1(input: unknown): LegacyValidationResult {
  if (!isAstDepthWithinLimit(input)) {
    return { ok: false, error: 'Project AST exceeds the maximum supported depth of ' + MAX_AST_DEPTH + '.' };
  }
  const envelopeError = validateEnvelope(input);
  if (envelopeError) return { ok: false, error: envelopeError };
  if (!isRecord(input) || input.formatVersion !== FOLIO_LEGACY_FORMAT_VERSION) {
    return { ok: false, error: 'The file is not a supported version 1 Folio project.' };
  }
  if (!isDocument(input.document)) {
    return { ok: false, error: 'Legacy document dimensions, background or node list is invalid.' };
  }
  return { ok: true, project: input as unknown as FolioProjectV1 };
}

export function validateProject(input: unknown): ValidationResult {
  if (
    input !== null &&
    typeof input === 'object' &&
    deeplyFrozenObjects.has(input as object) &&
    validatedFrozenProjects.has(input as object)
  ) {
    return { ok: true, project: input as FolioProject };
  }
  if (!isAstDepthWithinLimit(input)) {
    return { ok: false, error: 'Project AST exceeds the maximum supported depth of ' + MAX_AST_DEPTH + '.' };
  }
  const envelopeError = validateEnvelope(input);
  if (envelopeError) return { ok: false, error: envelopeError };

  if (!isRecord(input) || input.formatVersion !== FOLIO_FORMAT_VERSION) {
    return {
      ok: false,
      error: `Unsupported .flop format version: ${String(isRecord(input) ? input.formatVersion : 'unknown')}. This build supports version ${FOLIO_FORMAT_VERSION}.`,
    };
  }

  if (!isString(input.activePageId) ||
      !Array.isArray(input.pages) || input.pages.length === 0 ||
      !Array.isArray(input.components) ||
      !Array.isArray(input.logicGraphs) ||
      !Array.isArray(input.assets)) {
    return { ok: false, error: 'Project pages, components, logic graphs or assets are missing.' };
  }

  if (input.designTokens !== undefined) {
    const tokensFrozen = deeplyFrozenObjects.has(input.designTokens as object);
    if (!(tokensFrozen && validatedFrozenTokens.has(input.designTokens as object))) {
      if (!isDesignTokenCollection(input.designTokens)) {
        return { ok: false, error: 'Project design tokens contain invalid values, missing themes, or cyclic/incompatible aliases.' };
      }
      if (tokensFrozen) validatedFrozenTokens.add(input.designTokens as object);
    }
  }

  if (input.codeModules !== undefined) {
    const modulesFrozen = deeplyFrozenObjects.has(input.codeModules as object);
    if (!(modulesFrozen && validatedFrozenCodeModules.has(input.codeModules as object))) {
      if (!isCodeModuleList(input.codeModules)) {
        return { ok: false, error: 'Project code modules contain invalid paths, duplicate IDs, or unsupported mappings.' };
      }
      if (modulesFrozen) validatedFrozenCodeModules.add(input.codeModules as object);
    }
  }

  let applicationIds: Set<string> | null = null;
  if (input.applications !== undefined) {
    if (!Array.isArray(input.applications) || input.applications.length === 0 || input.applications.length > 100) {
      return { ok: false, error: 'Project applications must be a non-empty array of valid application definitions.' };
    }
    applicationIds = new Set<string>();
    const appSlugs = new Set<string>();
    for (const app of input.applications) {
      if (
        !isRecord(app) ||
        !isString(app.id) || !app.id.trim() || app.id.length > 128 ||
        !isString(app.name) || !app.name.trim() || app.name.length > 160 ||
        !isString(app.slug) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app.slug) ||
        !isString(app.basePath) || !app.basePath.startsWith('/') || /[\u0000-\u001F\u007F\u2028\u2029]/.test(app.basePath)
      ) {
        return { ok: false, error: 'One or more project application definitions are invalid.' };
      }
      if (applicationIds.has(app.id)) {
        return { ok: false, error: 'Application IDs must be unique within a project.' };
      }
      if (appSlugs.has(app.slug)) {
        return { ok: false, error: 'Application slugs must be unique within a project.' };
      }
      applicationIds.add(app.id);
      appSlugs.add(app.slug);
    }
    if (input.activeApplicationId !== undefined) {
      if (!isString(input.activeApplicationId) || !applicationIds.has(input.activeApplicationId)) {
        return { ok: false, error: 'The active application ID does not belong to this project.' };
      }
    }
  } else if (input.activeApplicationId !== undefined && (!isString(input.activeApplicationId) || !input.activeApplicationId.trim())) {
    return { ok: false, error: 'The active application ID must be a non-empty string.' };
  }

  const pageIds = new Set<string>();
  const pageById = new Map<string, { id: string; name: string; document: FolioDocument }>();
  const routes = new Set<string>();
  for (let i = 0; i < input.pages.length; i += 1) {
    const page = input.pages[i];
    if (!isRecord(page) || !isString(page.id) || !page.id ||
        !isString(page.name) || !page.name.trim() ||
        !isString(page.route) || !page.route.startsWith('/') || /[\u0000-\u001F\u007F\u2028\u2029]/.test(page.route) ||
        (page.applicationId !== undefined && (!isString(page.applicationId) || !page.applicationId.trim())) ||
        !isDocument(page.document)) {
      return { ok: false, error: 'One or more pages contain invalid route or document data.' };
    }
    if (applicationIds && page.applicationId !== undefined && !applicationIds.has(page.applicationId)) {
      return { ok: false, error: `Page "${page.name}" references unknown application "${page.applicationId}".` };
    }
    if (pageIds.has(page.id)) return { ok: false, error: 'Page IDs must be unique within a project.' };
    if (routes.has(page.route)) return { ok: false, error: 'Page routes must be unique within a project.' };
    pageIds.add(page.id);
    pageById.set(page.id, page as { id: string; name: string; document: FolioDocument });
    routes.add(page.route);
  }

  if (!pageIds.has(input.activePageId)) {
    return { ok: false, error: 'The active page ID does not belong to this project.' };
  }

  const componentIds = new Set<string>();
  const componentsArray = input.components as unknown as ComponentDefinition[];
  const projectDesignTokens = input.designTokens as DesignTokenCollection | undefined;
  const masterNodesCache = new Map<string, Map<string, DesignNode>>();

  for (let i = 0; i < input.components.length; i += 1) {
    const component = input.components[i];
    if (!isRecord(component) || !isString(component.id) || !component.id ||
        !isString(component.name) || !component.name.trim() ||
        !isString(component.createdAt) || !isString(component.updatedAt) ||
        !isDocument(component.document)) {
      return { ok: false, error: 'One or more component definitions are invalid.' };
    }
    if (componentIds.has(component.id)) return { ok: false, error: 'Component IDs must be unique within a project.' };

    const compFrozen = deeplyFrozenObjects.has(component as object);
    const tokensFrozen = projectDesignTokens === undefined || deeplyFrozenObjects.has(projectDesignTokens as unknown as object);
    const componentsFrozen = deeplyFrozenObjects.has(componentsArray as unknown as object);
    const cachedCompEntry = compFrozen ? validatedFrozenComponentsContext.get(component as object) : undefined;
    const cachedCompValid = Boolean(
      compFrozen &&
      tokensFrozen &&
      componentsFrozen &&
      cachedCompEntry &&
      cachedCompEntry.tokens === (projectDesignTokens ?? null) &&
      cachedCompEntry.components === componentsArray,
    );

    if (!cachedCompValid) {
      const masterNodesById = new Map((component.document as FolioDocument).nodes.map((node) => [node.id, node]));
      masterNodesCache.set(component.id, masterNodesById);
      if (component.variants !== undefined && !isComponentVariantsList(component.variants, masterNodesById)) {
        return { ok: false, error: `Component "${component.name}" contains invalid variant definitions.` };
      }
      if (component.slots !== undefined && !isComponentSlotsList(component.slots, masterNodesById)) {
        return { ok: false, error: `Component "${component.name}" contains invalid slot definitions.` };
      }
      if (component.nodeLogicEnabled !== undefined && typeof component.nodeLogicEnabled !== 'boolean') {
        return { ok: false, error: `Component "${component.name}" contains an invalid nodeLogicEnabled flag.` };
      }
      if (component.animations !== undefined) {
        if (!isAnimationClipList(component.animations)) {
          return { ok: false, error: `Component "${component.name}" contains invalid animation clips.` };
        }
        const componentNodeIds = new Set((component.document as FolioDocument).nodes.map((node) => node.id));
        for (const clip of component.animations) {
          const trackReferenceError = validateAnimationTrackNodeReferences(
            clip,
            componentNodeIds,
            `in component "${component.name}"`,
          );
          if (trackReferenceError) return { ok: false, error: trackReferenceError };
        }
        const missingComponentScrollClip = component.animations.find(
          (clip) =>
            clip.scrollTrigger?.triggerNodeId &&
            !(component.document as FolioDocument).nodes.some(
              (node) => node.id === clip.scrollTrigger?.triggerNodeId,
            ),
        );
        if (missingComponentScrollClip?.scrollTrigger?.triggerNodeId) {
          return {
            ok: false,
            error: `Animation clip "${missingComponentScrollClip.name}" references missing scroll trigger node "${missingComponentScrollClip.scrollTrigger.triggerNodeId}" in component "${component.name}".`,
          };
        }
        const componentPinError = validateScrollPinTargets(
          component.animations,
          (component.document as FolioDocument).nodes,
          `in component "${component.name}"`,
        );
        if (componentPinError) return { ok: false, error: componentPinError };
        const compBoneRefError = validateClipBoneTracksReferences(
          component.animations,
          (component.document as FolioDocument).rigs,
          `component "${component.name}"`,
        );
        if (compBoneRefError) {
          return { ok: false, error: compBoneRefError };
        }
      }
      if (component.stateMachines !== undefined) {
        if (!isAnimationStateMachineList(component.stateMachines, STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER)) {
          return { ok: false, error: `Component "${component.name}" contains invalid animation state machines.` };
        }
        const compSmRefError = validateStateMachineScopeReferences(component.stateMachines, {
          scope: 'component',
          ownerLabel: `component "${component.name}"`,
          clips: component.animations as AnimationClip[] | undefined,
          rigs: (component.document as FolioDocument).rigs,
        });
        if (compSmRefError) {
          return { ok: false, error: compSmRefError };
        }
      }
      if (component.scope !== undefined && component.scope !== 'global' && component.scope !== 'local') {
        return { ok: false, error: `Component "${component.name}" contains an invalid scope.` };
      }
      if (component.applicationId !== undefined && (!isString(component.applicationId) || !component.applicationId.trim())) {
        return { ok: false, error: `Component "${component.name}" contains an invalid applicationId.` };
      }
      if (component.scope === 'local' && (!isString(component.applicationId) || !component.applicationId.trim())) {
        return { ok: false, error: `Local component "${component.name}" must specify an owning applicationId.` };
      }
      if (applicationIds && component.applicationId !== undefined && !applicationIds.has(component.applicationId)) {
        return { ok: false, error: `Component "${component.name}" references unknown application "${component.applicationId}".` };
      }
    }
    componentIds.add(component.id);
  }

  const componentsById = new Map(componentsArray.map((component) => [component.id, component]));
  for (let i = 0; i < componentsArray.length; i += 1) {
    const compErr = validateComponentCrossChecks(
      componentsArray[i],
      projectDesignTokens,
      componentsArray,
      componentsById,
      masterNodesCache,
    );
    if (compErr) return { ok: false, error: compErr };
  }

  const dagError = validateComponentGraphAcyclic(componentsArray);
  if (dagError) return { ok: false, error: dagError };

  const pagesArray = input.pages as Array<{ name: string; document: FolioDocument }>;
  for (let i = 0; i < pagesArray.length; i += 1) {
    const pageErr = validatePageCrossChecks(
      pagesArray[i],
      projectDesignTokens,
      componentsArray,
      componentsById,
      masterNodesCache,
    );
    if (pageErr) return { ok: false, error: pageErr };
  }

  const logicFrozen = deeplyFrozenObjects.has(input.logicGraphs as object);
  const pagesFrozen = deeplyFrozenObjects.has(input.pages as object);
  const componentsFrozenForLogic = deeplyFrozenObjects.has(input.components as object);
  const cachedLogicCtx = logicFrozen
    ? validatedFrozenLogicGraphsContext.get(input.logicGraphs as object)
    : undefined;
  const logicContextValid = Boolean(
    logicFrozen &&
    pagesFrozen &&
    componentsFrozenForLogic &&
    cachedLogicCtx &&
    cachedLogicCtx.pages === input.pages &&
    cachedLogicCtx.components === input.components,
  );
  if (!logicContextValid) {
    const graphIds = new Set<string>();
    for (const graph of input.logicGraphs) {
      if (!isLogicGraph(graph)) {
        return { ok: false, error: 'One or more logic graphs contain invalid variables, nodes, or connections.' };
      }
      if (graphIds.has(graph.id)) {
        return { ok: false, error: 'Logic graph IDs must be unique within a project.' };
      }
      graphIds.add(graph.id);
      if (graph.scope === 'page' && (!graph.targetId || !pageIds.has(graph.targetId))) {
        return { ok: false, error: `Logic graph "${graph.name}" references missing page "${String(graph.targetId)}".` };
      }
      if (graph.scope === 'component' && (!graph.targetId || !componentIds.has(graph.targetId))) {
        return { ok: false, error: `Logic graph "${graph.name}" references missing component "${String(graph.targetId)}".` };
      }
    }
    if (logicFrozen && pagesFrozen && componentsFrozenForLogic) {
      validatedFrozenLogicGraphsContext.set(input.logicGraphs as object, {
        pages: input.pages,
        components: input.components,
      });
    }
  }

  if (input.animations !== undefined) {
    const animFrozen = deeplyFrozenObjects.has(input.animations as object);
    const animContextValid = Boolean(
      animFrozen &&
      pagesFrozen &&
      validatedFrozenAnimationsContext.get(input.animations as object) === input.pages,
    );
    if (!animContextValid) {
      if (!isAnimationClipList(input.animations)) {
        return { ok: false, error: 'Project animations contain invalid clip timing, tracks, keyframes, or duplicate IDs.' };
      }
      const pageNodeIdsById = new Map<string, ReadonlySet<string>>();
      for (const clip of input.animations) {
        const ownerPage = pageById.get(clip.pageId);
        if (!ownerPage) {
          return { ok: false, error: `Animation clip "${clip.name}" references missing page "${clip.pageId}".` };
        }
        let ownerNodeIds = pageNodeIdsById.get(ownerPage.id);
        if (!ownerNodeIds) {
          ownerNodeIds = new Set(ownerPage.document.nodes.map((node) => node.id));
          pageNodeIdsById.set(ownerPage.id, ownerNodeIds);
        }
        const trackReferenceError = validateAnimationTrackNodeReferences(
          clip,
          ownerNodeIds,
          `on page "${ownerPage.name}"`,
        );
        if (trackReferenceError) return { ok: false, error: trackReferenceError };
        if (
          clip.scrollTrigger?.triggerNodeId &&
          !ownerPage.document.nodes.some((node) => node.id === clip.scrollTrigger?.triggerNodeId)
        ) {
          return {
            ok: false,
            error: `Animation clip "${clip.name}" references missing scroll trigger node "${clip.scrollTrigger.triggerNodeId}" on page "${ownerPage.name}".`,
          };
        }
        const pagePinError = validateScrollPinTargets([clip], ownerPage.document.nodes, `on page "${ownerPage.name}"`);
        if (pagePinError) return { ok: false, error: pagePinError };
        const pageBoneRefError = validateClipBoneTracksReferences(
          [clip],
          ownerPage.document.rigs,
          `page "${ownerPage.name}"`,
        );
        if (pageBoneRefError) {
          return { ok: false, error: pageBoneRefError };
        }
      }
      if (animFrozen && pagesFrozen) {
        validatedFrozenAnimationsContext.set(input.animations as object, input.pages);
      }
    }
  }

  if (input.stateMachines !== undefined) {
    const smFrozen = deeplyFrozenObjects.has(input.stateMachines as object);
    const animFrozenForSm = input.animations === undefined || deeplyFrozenObjects.has(input.animations as object);
    const cachedSmCtx = smFrozen
      ? validatedFrozenStateMachinesContext.get(input.stateMachines as object)
      : undefined;
    const smContextValid = Boolean(
      smFrozen &&
      pagesFrozen &&
      animFrozenForSm &&
      cachedSmCtx &&
      cachedSmCtx.pages === input.pages &&
      cachedSmCtx.animations === input.animations,
    );
    if (!smContextValid) {
      if (!isAnimationStateMachineList(input.stateMachines, STATE_MACHINE_LIMITS.MAX_MACHINES_PER_PROJECT)) {
        return { ok: false, error: 'Project state machines contain invalid states, parameters, transitions, or duplicate IDs.' };
      }
      const pageSmRefError = validateStateMachineScopeReferences(input.stateMachines, {
        scope: 'page',
        ownerLabel: 'project',
        validPageIds: pageIds,
        clips: input.animations as AnimationClip[] | undefined,
        rigsByPage: new Map(input.pages.map((page) => [page.id, page.document.rigs ?? []] as const)),
      });
      if (pageSmRefError) {
        return { ok: false, error: pageSmRefError };
      }
      if (smFrozen && pagesFrozen && animFrozenForSm) {
        validatedFrozenStateMachinesContext.set(input.stateMachines as object, {
          pages: input.pages,
          animations: input.animations,
        });
      }
    }
  }

  if (input.customEasings !== undefined) {
    if (!isCustomEasingPresetList(input.customEasings)) {
      return { ok: false, error: 'Project custom easing presets contain invalid curve definitions or duplicate IDs.' };
    }
  }

  if (input.logicFramePresets !== undefined) {
    if (!Array.isArray(input.logicFramePresets) || input.logicFramePresets.length > 128) {
      return { ok: false, error: 'Project logic frame presets must be an array of valid frame presets.' };
    }
    const presetIds = new Set<string>();
    for (const preset of input.logicFramePresets) {
      if (!isLogicFramePreset(preset)) {
        return { ok: false, error: 'One or more saved logic frame presets contain invalid data.' };
      }
      if (presetIds.has(preset.id)) {
        return { ok: false, error: 'Logic frame preset IDs must be unique within a project.' };
      }
      presetIds.add(preset.id);
    }
  }

  const assetsFrozen = deeplyFrozenObjects.has(input.assets as object);
  if (!(assetsFrozen && validatedFrozenAssets.has(input.assets as object))) {
    if (!input.assets.every(isAssetReference)) {
      return { ok: false, error: 'One or more asset references are invalid.' };
    }
    if (assetsFrozen) validatedFrozenAssets.add(input.assets as object);
  }

  if (deeplyFrozenObjects.has(input as object)) {
    validatedFrozenProjects.add(input as object);
  }
  return { ok: true, project: input as unknown as FolioProject };
}

/**
 * Incremental project validator against a previously validated, deeply frozen
 * canonical project. Unchanged deeply frozen pages, components, tokens, code
 * modules, and nodes bypass redundant O(N) re-validation while maintaining
 * 100% equivalence with full validateProject().
 */
export function validateProjectIncremental(
  previousValidProject: FolioProject | null | undefined,
  candidateInput: unknown,
): ValidationResult {
  if (
    candidateInput !== null &&
    typeof candidateInput === 'object' &&
    deeplyFrozenObjects.has(candidateInput as object) &&
    validatedFrozenProjects.has(candidateInput as object)
  ) {
    return { ok: true, project: candidateInput as FolioProject };
  }
  if (
    previousValidProject &&
    candidateInput === previousValidProject &&
    deeplyFrozenObjects.has(previousValidProject as unknown as object)
  ) {
    validatedFrozenProjects.add(previousValidProject as unknown as object);
    return { ok: true, project: previousValidProject };
  }

  // Fast path: single-page, same-topology node property edit (e.g. color, opacity,
  // stroke, style, text, geometry) against an already validated & deeply frozen project.
  // Preserves 100% equivalence with validateProject() while validating only changed nodes.
  if (
    previousValidProject &&
    deeplyFrozenObjects.has(previousValidProject as unknown as object) &&
    isRecord(candidateInput) &&
    candidateInput.format === previousValidProject.format &&
    candidateInput.formatVersion === previousValidProject.formatVersion &&
    candidateInput.appVersion === previousValidProject.appVersion &&
    candidateInput.activePageId === previousValidProject.activePageId &&
    candidateInput.activeApplicationId === previousValidProject.activeApplicationId &&
    candidateInput.applications === previousValidProject.applications &&
    candidateInput.components === previousValidProject.components &&
    candidateInput.logicGraphs === previousValidProject.logicGraphs &&
    candidateInput.assets === previousValidProject.assets &&
    candidateInput.designTokens === previousValidProject.designTokens &&
    candidateInput.codeModules === previousValidProject.codeModules &&
    candidateInput.animations === previousValidProject.animations &&
    candidateInput.stateMachines === previousValidProject.stateMachines &&
    candidateInput.customEasings === previousValidProject.customEasings &&
    candidateInput.logicFramePresets === previousValidProject.logicFramePresets &&
    isMetadata(candidateInput.metadata) &&
    Array.isArray(candidateInput.pages) &&
    candidateInput.pages.length === previousValidProject.pages.length
  ) {
    const prevPages = previousValidProject.pages;
    const nextPages = candidateInput.pages as unknown[];
    let changedPageIdx = -1;
    let multiplePagesChanged = false;
    for (let i = 0; i < prevPages.length; i += 1) {
      if (nextPages[i] !== prevPages[i]) {
        if (changedPageIdx !== -1) {
          multiplePagesChanged = true;
          break;
        }
        changedPageIdx = i;
      }
    }

    if (!multiplePagesChanged && changedPageIdx >= 0) {
      const prevPage = prevPages[changedPageIdx];
      const nextPage = nextPages[changedPageIdx];
      if (
        isRecord(nextPage) &&
        nextPage.id === prevPage.id &&
        nextPage.name === prevPage.name &&
        nextPage.route === prevPage.route &&
        nextPage.applicationId === prevPage.applicationId &&
        isRecord(nextPage.document)
      ) {
        const prevDoc = prevPage.document;
        const nextDoc = nextPage.document;
        if (
          nextDoc.id === prevDoc.id &&
          isString(nextDoc.name) &&
          isFiniteNumber(nextDoc.width) && nextDoc.width > 0 &&
          isFiniteNumber(nextDoc.height) && nextDoc.height > 0 &&
          isString(nextDoc.background) &&
          nextDoc.rigs === prevDoc.rigs &&
          Array.isArray(nextDoc.nodes) &&
          nextDoc.nodes.length === prevDoc.nodes.length
        ) {
          const prevNodes = prevDoc.nodes;
          const nextNodes = nextDoc.nodes as unknown[];
          const changedIndices: number[] = [];
          let topologyUnchanged = true;

          for (let i = 0; i < prevNodes.length; i += 1) {
            const nextNode = nextNodes[i];
            const prevNode = prevNodes[i];
            if (nextNode === prevNode) continue;
            if (
              !isRecord(nextNode) ||
              nextNode.id !== prevNode.id ||
              nextNode.parentId !== prevNode.parentId ||
              nextNode.clipMaskBaseId !== prevNode.clipMaskBaseId
            ) {
              topologyUnchanged = false;
              break;
            }
            changedIndices.push(i);
          }

          if (topologyUnchanged) {
            let componentsById: Map<string, ComponentDefinition> | null = null;
            let masterNodesCache: Map<string, Map<string, DesignNode>> | null = null;
            for (let c = 0; c < changedIndices.length; c += 1) {
              const idx = changedIndices[c];
              const nextNode = nextNodes[idx];
              if (!isValidatedDesignNode(nextNode)) {
                return { ok: false, error: 'One or more pages contain invalid route or document data.' };
              }
              const typedNode = nextNode as DesignNode;
              if (typedNode.tokenBindings !== undefined && typedNode.tokenBindings !== prevNodes[idx].tokenBindings) {
                const tokenCheck = validateNodeTokenBindings(typedNode, previousValidProject.designTokens);
                if (!tokenCheck.ok) {
                  return { ok: false, error: `Page "${prevPage.name}": ${tokenCheck.error}` };
                }
              }
              if (typedNode.type === 'component-instance') {
                if (!componentsById) {
                  componentsById = new Map(previousValidProject.components.map((comp) => [comp.id, comp]));
                  masterNodesCache = new Map();
                }
                const refErr = validateComponentInstanceReference(
                  typedNode,
                  'A page',
                  componentsById,
                  masterNodesCache!,
                );
                if (refErr) return { ok: false, error: refErr };
              }
            }
            if (deeplyFrozenObjects.has(candidateInput as object)) {
              validatedFrozenProjects.add(candidateInput as object);
            }
            return { ok: true, project: candidateInput as unknown as FolioProject };
          }
        }
      }
    }
  }

  return validateProject(candidateInput);
}

export function requireValidProject(input: unknown): FolioProject {
  const result = validateProject(input);
  if (!result.ok || !result.project) {
    throw new Error(result.error ?? 'Invalid Folio project.');
  }
  return result.project;
}

export function requireValidProjectV1(input: unknown): FolioProjectV1 {
  const result = validateProjectV1(input);
  if (!result.ok || !result.project) {
    throw new Error(result.error ?? 'Invalid legacy Folio project.');
  }
  return result.project;
}
