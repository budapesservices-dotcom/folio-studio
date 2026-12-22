import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  CodeModuleRecord,
  ComponentDefinition,
  CustomEasingPreset,
  DesignNode,
  DesignTokenCollection,
  DocumentHeightMode,
  FolioApplication,
  FolioPage,
  FolioProject,
  LogicFramePreset,
  LogicGraph,
  RigDefinition,
} from '../../core/document/types';

export const DEFAULT_DELTA_HISTORY_LIMIT = 200;

export interface DocumentNodesDelta {
  readonly documentId: string;
  readonly documentNameBefore: string;
  readonly documentNameAfter: string;
  readonly widthBefore: number;
  readonly widthAfter: number;
  readonly heightBefore: number;
  readonly heightAfter: number;
  readonly heightModeChanged?: boolean;
  readonly heightModeBefore?: DocumentHeightMode;
  readonly heightModeAfter?: DocumentHeightMode;
  readonly minHeightChanged?: boolean;
  readonly minHeightBefore?: number;
  readonly minHeightAfter?: number;
  readonly backgroundBefore: string;
  readonly backgroundAfter: string;
  /** Ordered IDs before/after enable O(changed nodes) reconstruction without cloning untouched nodes. */
  readonly beforeOrder: readonly string[];
  readonly afterOrder: readonly string[];
  /** Nodes removed or modified (pre-change reference). */
  readonly removedOrPreviousNodes: ReadonlyArray<readonly [string, DesignNode]>;
  /** Nodes added or modified (post-change reference). */
  readonly addedOrNextNodes: ReadonlyArray<readonly [string, DesignNode]>;
  readonly rigsChanged?: boolean;
  readonly rigsBefore?: readonly RigDefinition[];
  readonly rigsAfter?: readonly RigDefinition[];
}

export interface PageDeltaEntry {
  readonly kind: 'added' | 'removed' | 'updated';
  readonly pageId: string;
  readonly beforePage?: FolioPage;
  readonly afterPage?: FolioPage;
  /** Present when only document/metadata fields changed on an existing page. */
  readonly documentDelta?: DocumentNodesDelta;
}

export interface ComponentDeltaEntry {
  readonly kind: 'added' | 'removed' | 'updated';
  readonly componentId: string;
  readonly beforeComponent?: ComponentDefinition;
  readonly afterComponent?: ComponentDefinition;
}

export interface ProjectDelta {
  readonly id: string;
  readonly label?: string;
  readonly coalesceKey?: string | null;
  readonly metadataBefore?: FolioProject['metadata'];
  readonly metadataAfter?: FolioProject['metadata'];
  readonly activePageIdBefore?: string;
  readonly activePageIdAfter?: string;
  readonly applicationsChanged?: boolean;
  readonly applicationsBefore?: readonly FolioApplication[];
  readonly applicationsAfter?: readonly FolioApplication[];
  readonly activeApplicationIdChanged?: boolean;
  readonly activeApplicationIdBefore?: string;
  readonly activeApplicationIdAfter?: string;
  readonly pageOrderBefore?: readonly string[];
  readonly pageOrderAfter?: readonly string[];
  readonly pages: readonly PageDeltaEntry[];
  readonly componentOrderBefore?: readonly string[];
  readonly componentOrderAfter?: readonly string[];
  readonly components: readonly ComponentDeltaEntry[];
  readonly designTokensChanged?: boolean;
  readonly designTokensBefore?: DesignTokenCollection;
  readonly designTokensAfter?: DesignTokenCollection;
  readonly codeModulesChanged?: boolean;
  readonly codeModulesBefore?: readonly CodeModuleRecord[];
  readonly codeModulesAfter?: readonly CodeModuleRecord[];
  readonly logicGraphsChanged?: boolean;
  readonly logicGraphsBefore?: readonly LogicGraph[];
  readonly logicGraphsAfter?: readonly LogicGraph[];
  readonly assetsChanged?: boolean;
  readonly assetsBefore?: readonly AssetReference[];
  readonly assetsAfter?: readonly AssetReference[];
  readonly animationsChanged?: boolean;
  readonly animationsBefore?: readonly AnimationClip[];
  readonly animationsAfter?: readonly AnimationClip[];
  readonly stateMachinesChanged?: boolean;
  readonly stateMachinesBefore?: readonly AnimationStateMachine[];
  readonly stateMachinesAfter?: readonly AnimationStateMachine[];
  readonly customEasingsChanged?: boolean;
  readonly customEasingsBefore?: readonly CustomEasingPreset[];
  readonly customEasingsAfter?: readonly CustomEasingPreset[];
  readonly logicFramePresetsChanged?: boolean;
  readonly logicFramePresetsBefore?: readonly LogicFramePreset[];
  readonly logicFramePresetsAfter?: readonly LogicFramePreset[];
}

export interface DeltaHistoryTimeline {
  readonly current: FolioProject;
  readonly past: readonly ProjectDelta[];
  readonly future: readonly ProjectDelta[];
  readonly maxEntries: number;
  readonly activeCoalesceKey: string | null;
}

let deltaSequence = 0;

function nextDeltaId(): string {
  deltaSequence += 1;
  return `delta-${deltaSequence}`;
}

function areValuesDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areValuesDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    const k = aKeys[i];
    if (!Object.prototype.hasOwnProperty.call(bRec, k)) return false;
    if (!areValuesDeepEqual(aRec[k], bRec[k])) return false;
  }
  return true;
}

function isDocumentNodesDeltaEmpty(delta: DocumentNodesDelta): boolean {
  if (
    delta.removedOrPreviousNodes.length > 0 ||
    delta.addedOrNextNodes.length > 0 ||
    delta.documentNameBefore !== delta.documentNameAfter ||
    delta.widthBefore !== delta.widthAfter ||
    delta.heightBefore !== delta.heightAfter ||
    delta.heightModeChanged ||
    delta.minHeightChanged ||
    delta.backgroundBefore !== delta.backgroundAfter ||
    delta.rigsChanged ||
    delta.beforeOrder.length !== delta.afterOrder.length
  ) {
    return false;
  }
  for (let i = 0; i < delta.beforeOrder.length; i += 1) {
    if (delta.beforeOrder[i] !== delta.afterOrder[i]) return false;
  }
  return true;
}

function computeDocumentNodesDelta(
  beforeDoc: FolioPage['document'],
  afterDoc: FolioPage['document'],
): DocumentNodesDelta {
  const beforeNodes = beforeDoc.nodes;
  const afterNodes = afterDoc.nodes;

  const rigsChanged =
    beforeDoc.rigs !== afterDoc.rigs && !areValuesDeepEqual(beforeDoc.rigs, afterDoc.rigs);
  const heightModeChanged = beforeDoc.heightMode !== afterDoc.heightMode;
  const minHeightChanged = beforeDoc.minHeight !== afterDoc.minHeight;

  // Fast path: identical node count and identical ID order (e.g. color/style/transform edits).
  // Avoids allocating two O(N) Maps and shares a single order array reference.
  if (beforeNodes.length === afterNodes.length) {
    let sameOrder = true;
    for (let i = 0; i < beforeNodes.length; i += 1) {
      if (beforeNodes[i].id !== afterNodes[i].id) {
        sameOrder = false;
        break;
      }
    }
    if (sameOrder) {
      const order: string[] = new Array(beforeNodes.length);
      const removedOrPreviousNodes: Array<readonly [string, DesignNode]> = [];
      const addedOrNextNodes: Array<readonly [string, DesignNode]> = [];
      for (let i = 0; i < beforeNodes.length; i += 1) {
        const beforeNode = beforeNodes[i];
        const afterNode = afterNodes[i];
        order[i] = beforeNode.id;
        if (beforeNode !== afterNode && !areValuesDeepEqual(beforeNode, afterNode)) {
          removedOrPreviousNodes.push([beforeNode.id, beforeNode]);
          addedOrNextNodes.push([afterNode.id, afterNode]);
        }
      }
      return {
        documentId: afterDoc.id,
        documentNameBefore: beforeDoc.name,
        documentNameAfter: afterDoc.name,
        widthBefore: beforeDoc.width,
        widthAfter: afterDoc.width,
        heightBefore: beforeDoc.height,
        heightAfter: afterDoc.height,
        backgroundBefore: beforeDoc.background,
        backgroundAfter: afterDoc.background,
        beforeOrder: order,
        afterOrder: order,
        removedOrPreviousNodes,
        addedOrNextNodes,
        ...(heightModeChanged ? { heightModeChanged: true, heightModeBefore: beforeDoc.heightMode, heightModeAfter: afterDoc.heightMode } : {}),
        ...(minHeightChanged ? { minHeightChanged: true, minHeightBefore: beforeDoc.minHeight, minHeightAfter: afterDoc.minHeight } : {}),
        ...(rigsChanged ? { rigsChanged: true, rigsBefore: beforeDoc.rigs, rigsAfter: afterDoc.rigs } : {}),
      };
    }
  }

  const beforeById = new Map<string, DesignNode>();
  const beforeOrder: string[] = new Array(beforeNodes.length);
  for (let i = 0; i < beforeNodes.length; i += 1) {
    const node = beforeNodes[i];
    beforeOrder[i] = node.id;
    beforeById.set(node.id, node);
  }

  const afterById = new Map<string, DesignNode>();
  const afterOrder: string[] = new Array(afterNodes.length);
  for (let i = 0; i < afterNodes.length; i += 1) {
    const node = afterNodes[i];
    afterOrder[i] = node.id;
    afterById.set(node.id, node);
  }

  const removedOrPreviousNodes: Array<readonly [string, DesignNode]> = [];
  const addedOrNextNodes: Array<readonly [string, DesignNode]> = [];

  for (const [id, beforeNode] of beforeById) {
    const afterNode = afterById.get(id);
    if (!afterNode || (beforeNode !== afterNode && !areValuesDeepEqual(beforeNode, afterNode))) {
      removedOrPreviousNodes.push([id, beforeNode]);
    }
  }

  for (const [id, afterNode] of afterById) {
    const beforeNode = beforeById.get(id);
    if (!beforeNode || (beforeNode !== afterNode && !areValuesDeepEqual(beforeNode, afterNode))) {
      addedOrNextNodes.push([id, afterNode]);
    }
  }

  return {
    documentId: afterDoc.id,
    documentNameBefore: beforeDoc.name,
    documentNameAfter: afterDoc.name,
    widthBefore: beforeDoc.width,
    widthAfter: afterDoc.width,
    heightBefore: beforeDoc.height,
    heightAfter: afterDoc.height,
    backgroundBefore: beforeDoc.background,
    backgroundAfter: afterDoc.background,
    beforeOrder,
    afterOrder,
    removedOrPreviousNodes,
    addedOrNextNodes,
    ...(heightModeChanged ? { heightModeChanged: true, heightModeBefore: beforeDoc.heightMode, heightModeAfter: afterDoc.heightMode } : {}),
    ...(minHeightChanged ? { minHeightChanged: true, minHeightBefore: beforeDoc.minHeight, minHeightAfter: afterDoc.minHeight } : {}),
    ...(rigsChanged ? { rigsChanged: true, rigsBefore: beforeDoc.rigs, rigsAfter: afterDoc.rigs } : {}),
  };
}

function applyDocumentNodesDelta(
  baseDoc: FolioPage['document'],
  delta: DocumentNodesDelta,
  direction: 'forward' | 'backward',
): FolioPage['document'] {
  const patches = direction === 'forward' ? delta.addedOrNextNodes : delta.removedOrPreviousNodes;
  const targetOrder = direction === 'forward' ? delta.afterOrder : delta.beforeOrder;

  // Fast path: same-order patch (no add/remove/reorder) — patch directly without allocating an O(N) Map.
  if (
    delta.beforeOrder === delta.afterOrder &&
    baseDoc.nodes.length === targetOrder.length &&
    patches.length <= 16
  ) {
    let matchesBase = true;
    for (let i = 0; i < targetOrder.length; i += 1) {
      if (baseDoc.nodes[i].id !== targetOrder[i]) {
        matchesBase = false;
        break;
      }
    }
    if (matchesBase) {
      const nextNodes = baseDoc.nodes.slice();
      for (let p = 0; p < patches.length; p += 1) {
        const [patchId, patchNode] = patches[p];
        for (let i = 0; i < nextNodes.length; i += 1) {
          if (nextNodes[i].id === patchId) {
            nextNodes[i] = patchNode;
            break;
          }
        }
      }
      const nextDoc: FolioPage['document'] = {
        ...baseDoc,
        id: delta.documentId,
        name: direction === 'forward' ? delta.documentNameAfter : delta.documentNameBefore,
        width: direction === 'forward' ? delta.widthAfter : delta.widthBefore,
        height: direction === 'forward' ? delta.heightAfter : delta.heightBefore,
        background: direction === 'forward' ? delta.backgroundAfter : delta.backgroundBefore,
        nodes: nextNodes,
      };
      if (delta.heightModeChanged) {
        const nextMode = direction === 'forward' ? delta.heightModeAfter : delta.heightModeBefore;
        if (nextMode !== undefined) {
          nextDoc.heightMode = nextMode;
        } else {
          delete nextDoc.heightMode;
        }
      }
      if (delta.minHeightChanged) {
        const nextMinH = direction === 'forward' ? delta.minHeightAfter : delta.minHeightBefore;
        if (nextMinH !== undefined) {
          nextDoc.minHeight = nextMinH;
        } else {
          delete nextDoc.minHeight;
        }
      }
      if (delta.rigsChanged) {
        const nextRigs = direction === 'forward' ? delta.rigsAfter : delta.rigsBefore;
        if (nextRigs !== undefined) {
          nextDoc.rigs = [...nextRigs];
        } else {
          delete nextDoc.rigs;
        }
      }
      return nextDoc;
    }
  }

  const nodeMap = new Map<string, DesignNode>();
  for (let i = 0; i < baseDoc.nodes.length; i += 1) {
    const node = baseDoc.nodes[i];
    nodeMap.set(node.id, node);
  }

  for (let i = 0; i < patches.length; i += 1) {
    const [id, node] = patches[i];
    nodeMap.set(id, node);
  }

  const nextNodes: DesignNode[] = new Array(targetOrder.length);
  for (let i = 0; i < targetOrder.length; i += 1) {
    const node = nodeMap.get(targetOrder[i]);
    if (!node) {
      throw new Error(`Delta history could not resolve node "${targetOrder[i]}" in document "${delta.documentId}".`);
    }
    nextNodes[i] = node;
  }

  const nextDoc: FolioPage['document'] = {
    ...baseDoc,
    id: delta.documentId,
    name: direction === 'forward' ? delta.documentNameAfter : delta.documentNameBefore,
    width: direction === 'forward' ? delta.widthAfter : delta.widthBefore,
    height: direction === 'forward' ? delta.heightAfter : delta.heightBefore,
    background: direction === 'forward' ? delta.backgroundAfter : delta.backgroundBefore,
    nodes: nextNodes,
  };
  if (delta.heightModeChanged) {
    const nextMode = direction === 'forward' ? delta.heightModeAfter : delta.heightModeBefore;
    if (nextMode !== undefined) {
      nextDoc.heightMode = nextMode;
    } else {
      delete nextDoc.heightMode;
    }
  }
  if (delta.minHeightChanged) {
    const nextMinH = direction === 'forward' ? delta.minHeightAfter : delta.minHeightBefore;
    if (nextMinH !== undefined) {
      nextDoc.minHeight = nextMinH;
    } else {
      delete nextDoc.minHeight;
    }
  }
  if (delta.rigsChanged) {
    const nextRigs = direction === 'forward' ? delta.rigsAfter : delta.rigsBefore;
    if (nextRigs !== undefined) {
      nextDoc.rigs = [...nextRigs];
    } else {
      delete nextDoc.rigs;
    }
  }
  return nextDoc;
}

export function isProjectDeltaEmpty(delta: ProjectDelta): boolean {
  return (
    delta.metadataAfter === undefined &&
    delta.activePageIdAfter === undefined &&
    !delta.applicationsChanged &&
    !delta.activeApplicationIdChanged &&
    delta.pageOrderAfter === undefined &&
    delta.pages.length === 0 &&
    delta.componentOrderAfter === undefined &&
    delta.components.length === 0 &&
    !delta.designTokensChanged &&
    !delta.codeModulesChanged &&
    !delta.logicGraphsChanged &&
    !delta.assetsChanged &&
    !delta.animationsChanged &&
    !delta.stateMachinesChanged &&
    !delta.customEasingsChanged &&
    !delta.logicFramePresetsChanged
  );
}

/**
 * Computes a minimal structural delta between two immutable FolioProject snapshots.
 * Untouched pages, components, and nodes are never copied.
 */
export function computeProjectDelta(
  before: FolioProject,
  after: FolioProject,
  options?: { label?: string; coalesceKey?: string | null },
): ProjectDelta {
  const pages: PageDeltaEntry[] = [];
  const beforePagesById = new Map(before.pages.map((p) => [p.id, p]));
  const afterPagesById = new Map(after.pages.map((p) => [p.id, p]));

  for (const afterPage of after.pages) {
    const beforePage = beforePagesById.get(afterPage.id);
    if (!beforePage) {
      pages.push({ kind: 'added', pageId: afterPage.id, afterPage });
    } else if (beforePage !== afterPage) {
      const candidateDocDelta =
        beforePage.document !== afterPage.document
          ? computeDocumentNodesDelta(beforePage.document, afterPage.document)
          : undefined;
      const docChanged = candidateDocDelta !== undefined && !isDocumentNodesDeltaEmpty(candidateDocDelta);
      const metaChanged =
        beforePage.name !== afterPage.name ||
        beforePage.route !== afterPage.route ||
        beforePage.applicationId !== afterPage.applicationId ||
        !areValuesDeepEqual(beforePage.prototypeScope, afterPage.prototypeScope);
      if (docChanged || metaChanged) {
        pages.push({
          kind: 'updated',
          pageId: afterPage.id,
          beforePage: metaChanged ? { ...beforePage, document: beforePage.document } : undefined,
          afterPage: metaChanged ? { ...afterPage, document: afterPage.document } : undefined,
          documentDelta: docChanged ? candidateDocDelta : undefined,
        });
      }
    }
  }

  for (const beforePage of before.pages) {
    if (!afterPagesById.has(beforePage.id)) {
      pages.push({ kind: 'removed', pageId: beforePage.id, beforePage });
    }
  }

  const pageOrderBefore = before.pages.map((p) => p.id);
  const pageOrderAfter = after.pages.map((p) => p.id);
  const pageOrderChanged =
    pageOrderBefore.length !== pageOrderAfter.length ||
    pageOrderBefore.some((id, idx) => id !== pageOrderAfter[idx]);

  const components: ComponentDeltaEntry[] = [];
  const beforeCompsById = new Map(before.components.map((c) => [c.id, c]));
  const afterCompsById = new Map(after.components.map((c) => [c.id, c]));

  for (const afterComp of after.components) {
    const beforeComp = beforeCompsById.get(afterComp.id);
    if (!beforeComp) {
      components.push({ kind: 'added', componentId: afterComp.id, afterComponent: afterComp });
    } else if (beforeComp !== afterComp) {
      components.push({
        kind: 'updated',
        componentId: afterComp.id,
        beforeComponent: beforeComp,
        afterComponent: afterComp,
      });
    }
  }

  for (const beforeComp of before.components) {
    if (!afterCompsById.has(beforeComp.id)) {
      components.push({ kind: 'removed', componentId: beforeComp.id, beforeComponent: beforeComp });
    }
  }

  const componentOrderBefore = before.components.map((c) => c.id);
  const componentOrderAfter = after.components.map((c) => c.id);
  const componentOrderChanged =
    componentOrderBefore.length !== componentOrderAfter.length ||
    componentOrderBefore.some((id, idx) => id !== componentOrderAfter[idx]);

  const designTokensChanged = before.designTokens !== after.designTokens && !areValuesDeepEqual(before.designTokens, after.designTokens);
  const codeModulesChanged = before.codeModules !== after.codeModules && !areValuesDeepEqual(before.codeModules, after.codeModules);
  const logicGraphsChanged = before.logicGraphs !== after.logicGraphs && !areValuesDeepEqual(before.logicGraphs, after.logicGraphs);
  const assetsChanged = before.assets !== after.assets && !areValuesDeepEqual(before.assets, after.assets);
  const animationsChanged = before.animations !== after.animations && !areValuesDeepEqual(before.animations, after.animations);
  const stateMachinesChanged =
    before.stateMachines !== after.stateMachines &&
    !areValuesDeepEqual(before.stateMachines, after.stateMachines);
  const customEasingsChanged =
    before.customEasings !== after.customEasings &&
    !areValuesDeepEqual(before.customEasings, after.customEasings);
  const logicFramePresetsChanged =
    before.logicFramePresets !== after.logicFramePresets &&
    !areValuesDeepEqual(before.logicFramePresets, after.logicFramePresets);

  const applicationsChanged =
    before.applications !== after.applications &&
    !areValuesDeepEqual(before.applications, after.applications);
  const activeApplicationIdChanged = before.activeApplicationId !== after.activeApplicationId;

  const hasNonMetadataChanges =
    before.activePageId !== after.activePageId ||
    applicationsChanged ||
    activeApplicationIdChanged ||
    pageOrderChanged ||
    pages.length > 0 ||
    componentOrderChanged ||
    components.length > 0 ||
    designTokensChanged ||
    codeModulesChanged ||
    logicGraphsChanged ||
    assetsChanged ||
    animationsChanged ||
    stateMachinesChanged ||
    customEasingsChanged ||
    logicFramePresetsChanged;

  const metadataCoreChanged =
    before.metadata.id !== after.metadata.id ||
    before.metadata.name !== after.metadata.name ||
    before.metadata.createdAt !== after.metadata.createdAt;
  const includeMetadataDelta =
    before.metadata !== after.metadata && (metadataCoreChanged || hasNonMetadataChanges);

  return {
    id: nextDeltaId(),
    ...(options?.label ? { label: options.label } : {}),
    ...(options?.coalesceKey !== undefined ? { coalesceKey: options.coalesceKey } : {}),
    ...(includeMetadataDelta
      ? { metadataBefore: before.metadata, metadataAfter: after.metadata }
      : {}),
    ...(before.activePageId !== after.activePageId
      ? { activePageIdBefore: before.activePageId, activePageIdAfter: after.activePageId }
      : {}),
    ...(applicationsChanged
      ? {
          applicationsChanged: true,
          applicationsBefore: before.applications,
          applicationsAfter: after.applications,
        }
      : {}),
    ...(activeApplicationIdChanged
      ? {
          activeApplicationIdChanged: true,
          activeApplicationIdBefore: before.activeApplicationId,
          activeApplicationIdAfter: after.activeApplicationId,
        }
      : {}),
    ...(pageOrderChanged ? { pageOrderBefore, pageOrderAfter } : {}),
    pages,
    ...(componentOrderChanged ? { componentOrderBefore, componentOrderAfter } : {}),
    components,
    ...(designTokensChanged
      ? {
          designTokensChanged: true,
          designTokensBefore: before.designTokens,
          designTokensAfter: after.designTokens,
        }
      : {}),
    ...(codeModulesChanged
      ? {
          codeModulesChanged: true,
          codeModulesBefore: before.codeModules,
          codeModulesAfter: after.codeModules,
        }
      : {}),
    ...(logicGraphsChanged
      ? {
          logicGraphsChanged: true,
          logicGraphsBefore: before.logicGraphs,
          logicGraphsAfter: after.logicGraphs,
        }
      : {}),
    ...(assetsChanged
      ? {
          assetsChanged: true,
          assetsBefore: before.assets,
          assetsAfter: after.assets,
        }
      : {}),
    ...(animationsChanged
      ? {
          animationsChanged: true,
          animationsBefore: before.animations,
          animationsAfter: after.animations,
        }
      : {}),
    ...(stateMachinesChanged
      ? {
          stateMachinesChanged: true,
          stateMachinesBefore: before.stateMachines,
          stateMachinesAfter: after.stateMachines,
        }
      : {}),
    ...(customEasingsChanged
      ? {
          customEasingsChanged: true,
          customEasingsBefore: before.customEasings,
          customEasingsAfter: after.customEasings,
        }
      : {}),
    ...(logicFramePresetsChanged
      ? {
          logicFramePresetsChanged: true,
          logicFramePresetsBefore: before.logicFramePresets,
          logicFramePresetsAfter: after.logicFramePresets,
        }
      : {}),
  };
}

export function applyProjectDelta(
  project: FolioProject,
  delta: ProjectDelta,
  direction: 'forward' | 'backward' = 'forward',
): FolioProject {
  if (isProjectDeltaEmpty(delta)) return project;

  let nextPages = project.pages;
  if (delta.pages.length > 0 || delta.pageOrderAfter) {
    const pageMap = new Map(project.pages.map((p) => [p.id, p]));
    for (const entry of delta.pages) {
      if (entry.kind === 'added') {
        if (direction === 'forward' && entry.afterPage) {
          pageMap.set(entry.pageId, entry.afterPage);
        } else {
          pageMap.delete(entry.pageId);
        }
      } else if (entry.kind === 'removed') {
        if (direction === 'forward') {
          pageMap.delete(entry.pageId);
        } else if (entry.beforePage) {
          pageMap.set(entry.pageId, entry.beforePage);
        }
      } else {
        const existing = pageMap.get(entry.pageId);
        if (!existing) continue;
        const metaTarget = direction === 'forward' ? entry.afterPage : entry.beforePage;
        const nextDoc = entry.documentDelta
          ? applyDocumentNodesDelta(existing.document, entry.documentDelta, direction)
          : existing.document;
        const updatedPage: FolioPage = {
          ...existing,
          ...(metaTarget ? { name: metaTarget.name, route: metaTarget.route } : {}),
          document: nextDoc,
        };
        if (metaTarget) {
          if (metaTarget.applicationId === undefined) delete updatedPage.applicationId;
          else updatedPage.applicationId = metaTarget.applicationId;
          if (metaTarget.prototypeScope === undefined) delete updatedPage.prototypeScope;
          else updatedPage.prototypeScope = metaTarget.prototypeScope;
        }
        pageMap.set(entry.pageId, updatedPage);
      }
    }

    const order =
      direction === 'forward'
        ? (delta.pageOrderAfter ?? project.pages.map((p) => p.id))
        : (delta.pageOrderBefore ?? project.pages.map((p) => p.id));
    nextPages = order.map((id) => {
      const page = pageMap.get(id);
      if (!page) throw new Error(`Delta history could not resolve page "${id}".`);
      return page;
    });
  }

  let nextComponents = project.components;
  if (delta.components.length > 0 || delta.componentOrderAfter) {
    const compMap = new Map(project.components.map((c) => [c.id, c]));
    for (const entry of delta.components) {
      if (entry.kind === 'added') {
        if (direction === 'forward' && entry.afterComponent) {
          compMap.set(entry.componentId, entry.afterComponent);
        } else {
          compMap.delete(entry.componentId);
        }
      } else if (entry.kind === 'removed') {
        if (direction === 'forward') {
          compMap.delete(entry.componentId);
        } else if (entry.beforeComponent) {
          compMap.set(entry.componentId, entry.beforeComponent);
        }
      } else {
        const replacement = direction === 'forward' ? entry.afterComponent : entry.beforeComponent;
        if (replacement) compMap.set(entry.componentId, replacement);
      }
    }

    const order =
      direction === 'forward'
        ? (delta.componentOrderAfter ?? project.components.map((c) => c.id))
        : (delta.componentOrderBefore ?? project.components.map((c) => c.id));
    nextComponents = order.map((id) => {
      const comp = compMap.get(id);
      if (!comp) throw new Error(`Delta history could not resolve component "${id}".`);
      return comp;
    });
  }

  const nextProject: FolioProject = {
    ...project,
    metadata:
      direction === 'forward'
        ? (delta.metadataAfter ?? project.metadata)
        : (delta.metadataBefore ?? project.metadata),
    activePageId:
      direction === 'forward'
        ? (delta.activePageIdAfter ?? project.activePageId)
        : (delta.activePageIdBefore ?? project.activePageId),
    pages: nextPages,
    components: nextComponents,
    logicGraphs: delta.logicGraphsChanged
      ? [...((direction === 'forward' ? delta.logicGraphsAfter : delta.logicGraphsBefore) ?? [])]
      : project.logicGraphs,
    assets: delta.assetsChanged
      ? [...((direction === 'forward' ? delta.assetsAfter : delta.assetsBefore) ?? [])]
      : project.assets,
  };

  if (delta.applicationsChanged) {
    const nextApplications = direction === 'forward' ? delta.applicationsAfter : delta.applicationsBefore;
    if (nextApplications === undefined) delete nextProject.applications;
    else nextProject.applications = [...nextApplications];
  }

  if (delta.activeApplicationIdChanged) {
    const nextActiveAppId =
      direction === 'forward' ? delta.activeApplicationIdAfter : delta.activeApplicationIdBefore;
    if (nextActiveAppId === undefined) delete nextProject.activeApplicationId;
    else nextProject.activeApplicationId = nextActiveAppId;
  }

  if (delta.designTokensChanged) {
    const nextTokens = direction === 'forward' ? delta.designTokensAfter : delta.designTokensBefore;
    if (nextTokens === undefined) delete nextProject.designTokens;
    else nextProject.designTokens = nextTokens;
  }

  if (delta.codeModulesChanged) {
    const nextModules = direction === 'forward' ? delta.codeModulesAfter : delta.codeModulesBefore;
    if (nextModules === undefined) delete nextProject.codeModules;
    else nextProject.codeModules = [...nextModules];
  }

  if (delta.animationsChanged) {
    const nextAnimations = direction === 'forward' ? delta.animationsAfter : delta.animationsBefore;
    if (nextAnimations === undefined) delete nextProject.animations;
    else nextProject.animations = [...nextAnimations];
  }

  if (delta.stateMachinesChanged) {
    const nextStateMachines =
      direction === 'forward' ? delta.stateMachinesAfter : delta.stateMachinesBefore;
    if (nextStateMachines === undefined) delete nextProject.stateMachines;
    else nextProject.stateMachines = [...nextStateMachines];
  }

  if (delta.customEasingsChanged) {
    const nextCustomEasings =
      direction === 'forward' ? delta.customEasingsAfter : delta.customEasingsBefore;
    if (nextCustomEasings === undefined) delete nextProject.customEasings;
    else nextProject.customEasings = [...nextCustomEasings];
  }

  if (delta.logicFramePresetsChanged) {
    const nextPresets =
      direction === 'forward' ? delta.logicFramePresetsAfter : delta.logicFramePresetsBefore;
    if (nextPresets === undefined) delete nextProject.logicFramePresets;
    else nextProject.logicFramePresets = [...nextPresets];
  }

  return nextProject;
}

export function createDeltaHistoryTimeline(
  initialProject: FolioProject,
  maxEntries = DEFAULT_DELTA_HISTORY_LIMIT,
): DeltaHistoryTimeline {
  return {
    current: initialProject,
    past: [],
    future: [],
    maxEntries: Math.max(1, maxEntries),
    activeCoalesceKey: null,
  };
}

/**
 * Fast-path coalescing for repeated edits on the same page/nodes (e.g. color picker
 * scrubbing or drag ticks): merges the incremental step (currentProject -> nextProject)
 * directly into previousDelta while preserving its original pre-drag baseline and
 * reusing frozen beforeOrder/afterOrder arrays without O(N) Map reconstruction.
 * Falls back to applyProjectDelta + computeProjectDelta for structural/multi-page edits.
 */
export function mergeCoalescedProjectDelta(
  previousDelta: ProjectDelta,
  currentProject: FolioProject,
  nextProject: FolioProject,
  options?: { label?: string; coalesceKey?: string | null },
): ProjectDelta {
  const canFastPathSinglePageDocEdit =
    previousDelta.pages.length === 1 &&
    previousDelta.pages[0].kind === 'updated' &&
    previousDelta.pages[0].documentDelta !== undefined &&
    previousDelta.pages[0].beforePage === undefined &&
    previousDelta.pages[0].afterPage === undefined &&
    previousDelta.pages[0].documentDelta.beforeOrder === previousDelta.pages[0].documentDelta.afterOrder &&
    previousDelta.activePageIdAfter === undefined &&
    !previousDelta.applicationsChanged &&
    !previousDelta.activeApplicationIdChanged &&
    previousDelta.pageOrderAfter === undefined &&
    previousDelta.componentOrderAfter === undefined &&
    previousDelta.components.length === 0 &&
    !previousDelta.designTokensChanged &&
    !previousDelta.codeModulesChanged &&
    !previousDelta.logicGraphsChanged &&
    !previousDelta.assetsChanged &&
    !previousDelta.animationsChanged &&
    !previousDelta.stateMachinesChanged &&
    !previousDelta.customEasingsChanged &&
    !previousDelta.logicFramePresetsChanged &&
    currentProject.activePageId === nextProject.activePageId &&
    currentProject.activeApplicationId === nextProject.activeApplicationId &&
    currentProject.applications === nextProject.applications &&
    currentProject.components === nextProject.components &&
    currentProject.designTokens === nextProject.designTokens &&
    currentProject.codeModules === nextProject.codeModules &&
    currentProject.logicGraphs === nextProject.logicGraphs &&
    currentProject.assets === nextProject.assets &&
    currentProject.animations === nextProject.animations &&
    currentProject.stateMachines === nextProject.stateMachines &&
    currentProject.customEasings === nextProject.customEasings &&
    currentProject.logicFramePresets === nextProject.logicFramePresets &&
    currentProject.pages.length === nextProject.pages.length;

  if (canFastPathSinglePageDocEdit) {
    const prevPageEntry = previousDelta.pages[0];
    const prevDocDelta = prevPageEntry.documentDelta!;
    let changedPageIdx = -1;
    let onlyTargetPageChanged = true;
    for (let i = 0; i < currentProject.pages.length; i += 1) {
      if (currentProject.pages[i] !== nextProject.pages[i]) {
        if (changedPageIdx !== -1 || currentProject.pages[i].id !== prevPageEntry.pageId) {
          onlyTargetPageChanged = false;
          break;
        }
        changedPageIdx = i;
      }
    }

    if (onlyTargetPageChanged && changedPageIdx >= 0) {
      const curPage = currentProject.pages[changedPageIdx];
      const nextPage = nextProject.pages[changedPageIdx];
      const curDoc = curPage.document;
      const nextDoc = nextPage.document;
      const pageMetaUnchanged =
        curPage.id === nextPage.id &&
        curPage.name === nextPage.name &&
        curPage.route === nextPage.route &&
        curPage.applicationId === nextPage.applicationId &&
        curDoc.id === nextDoc.id &&
        curDoc.id === prevDocDelta.documentId;

      if (pageMetaUnchanged && curDoc.nodes.length === nextDoc.nodes.length) {
        let sameOrder = true;
        const stepChangedIndices: number[] = [];
        for (let i = 0; i < curDoc.nodes.length; i += 1) {
          if (curDoc.nodes[i].id !== nextDoc.nodes[i].id) {
            sameOrder = false;
            break;
          }
          if (curDoc.nodes[i] !== nextDoc.nodes[i]) {
            stepChangedIndices.push(i);
          }
        }

        if (sameOrder && prevDocDelta.beforeOrder.length === curDoc.nodes.length) {
          const prevBeforeMap = new Map<string, DesignNode>(prevDocDelta.removedOrPreviousNodes);
          const nextAfterMap = new Map<string, DesignNode>(prevDocDelta.addedOrNextNodes);

          for (let s = 0; s < stepChangedIndices.length; s += 1) {
            const idx = stepChangedIndices[s];
            const curNode = curDoc.nodes[idx];
            const nextNode = nextDoc.nodes[idx];
            const baselineNode = prevBeforeMap.get(curNode.id) ?? curNode;
            if (areValuesDeepEqual(baselineNode, nextNode)) {
              prevBeforeMap.delete(curNode.id);
              nextAfterMap.delete(curNode.id);
            } else {
              if (!prevBeforeMap.has(curNode.id)) {
                prevBeforeMap.set(curNode.id, baselineNode);
              }
              nextAfterMap.set(curNode.id, nextNode);
            }
          }

          const baselineRigs = prevDocDelta.rigsChanged ? prevDocDelta.rigsBefore : curDoc.rigs;
          const mergedRigsChanged =
            baselineRigs !== nextDoc.rigs && !areValuesDeepEqual(baselineRigs, nextDoc.rigs);
          const baselineHeightMode = prevDocDelta.heightModeChanged ? prevDocDelta.heightModeBefore : curDoc.heightMode;
          const mergedHeightModeChanged = baselineHeightMode !== nextDoc.heightMode;
          const baselineMinHeight = prevDocDelta.minHeightChanged ? prevDocDelta.minHeightBefore : curDoc.minHeight;
          const mergedMinHeightChanged = baselineMinHeight !== nextDoc.minHeight;

          const mergedDocDelta: DocumentNodesDelta = {
            documentId: nextDoc.id,
            documentNameBefore: prevDocDelta.documentNameBefore,
            documentNameAfter: nextDoc.name,
            widthBefore: prevDocDelta.widthBefore,
            widthAfter: nextDoc.width,
            heightBefore: prevDocDelta.heightBefore,
            heightAfter: nextDoc.height,
            backgroundBefore: prevDocDelta.backgroundBefore,
            backgroundAfter: nextDoc.background,
            beforeOrder: prevDocDelta.beforeOrder,
            afterOrder: prevDocDelta.afterOrder,
            removedOrPreviousNodes: Array.from(prevBeforeMap.entries()),
            addedOrNextNodes: Array.from(nextAfterMap.entries()),
            ...(mergedHeightModeChanged
              ? { heightModeChanged: true, heightModeBefore: baselineHeightMode, heightModeAfter: nextDoc.heightMode }
              : {}),
            ...(mergedMinHeightChanged
              ? { minHeightChanged: true, minHeightBefore: baselineMinHeight, minHeightAfter: nextDoc.minHeight }
              : {}),
            ...(mergedRigsChanged
              ? { rigsChanged: true, rigsBefore: baselineRigs, rigsAfter: nextDoc.rigs }
              : {}),
          };

          const docChanged = !isDocumentNodesDeltaEmpty(mergedDocDelta);
          const metadataBefore = previousDelta.metadataBefore ?? currentProject.metadata;
          const metadataCoreChanged =
            metadataBefore.id !== nextProject.metadata.id ||
            metadataBefore.name !== nextProject.metadata.name ||
            metadataBefore.createdAt !== nextProject.metadata.createdAt;
          const includeMetadataDelta =
            metadataBefore !== nextProject.metadata && (metadataCoreChanged || docChanged);

          return {
            id: nextDeltaId(),
            ...(options?.label ?? previousDelta.label ? { label: options?.label ?? previousDelta.label } : {}),
            ...(options?.coalesceKey !== undefined ? { coalesceKey: options.coalesceKey } : {}),
            ...(includeMetadataDelta
              ? { metadataBefore, metadataAfter: nextProject.metadata }
              : {}),
            pages: docChanged
              ? [{ kind: 'updated', pageId: prevPageEntry.pageId, documentDelta: mergedDocDelta }]
              : [],
            components: [],
          };
        }
      }
    }
  }

  const baselineProject = applyProjectDelta(currentProject, previousDelta, 'backward');
  return computeProjectDelta(baselineProject, nextProject, {
    label: options?.label ?? previousDelta.label,
    coalesceKey: options?.coalesceKey,
  });
}

export function pushProjectDelta(
  timeline: DeltaHistoryTimeline,
  nextProject: FolioProject,
  options?: { label?: string; coalesceKey?: string | null },
): DeltaHistoryTimeline {
  if (nextProject === timeline.current) return timeline;

  const coalesceKey = options?.coalesceKey ?? null;
  if (
    coalesceKey &&
    timeline.activeCoalesceKey === coalesceKey &&
    timeline.past.length > 0
  ) {
    // Rebase against the pre-coalesced baseline so rapid slider/drag ticks
    // collapse into one clean atomic delta entry.
    const previousDelta = timeline.past[timeline.past.length - 1];
    const mergedDelta = mergeCoalescedProjectDelta(previousDelta, timeline.current, nextProject, {
      label: options?.label ?? previousDelta.label,
      coalesceKey,
    });
    if (isProjectDeltaEmpty(mergedDelta)) {
      return {
        ...timeline,
        current: nextProject,
        past: timeline.past.slice(0, -1),
        future: [],
        activeCoalesceKey: null,
      };
    }
    return {
      ...timeline,
      current: nextProject,
      past: [...timeline.past.slice(0, -1), mergedDelta],
      future: [],
      activeCoalesceKey: coalesceKey,
    };
  }

  const delta = computeProjectDelta(timeline.current, nextProject, {
    label: options?.label,
    coalesceKey,
  });
  if (isProjectDeltaEmpty(delta)) return timeline;

  const nextPast =
    timeline.past.length >= timeline.maxEntries
      ? [...timeline.past.slice(timeline.past.length - timeline.maxEntries + 1), delta]
      : [...timeline.past, delta];

  return {
    ...timeline,
    current: nextProject,
    past: nextPast,
    future: [],
    activeCoalesceKey: coalesceKey,
  };
}

export function commitDeltaCoalesceGroup(timeline: DeltaHistoryTimeline): DeltaHistoryTimeline {
  if (timeline.activeCoalesceKey === null) return timeline;
  return { ...timeline, activeCoalesceKey: null };
}

export function undoProjectDelta(timeline: DeltaHistoryTimeline): DeltaHistoryTimeline {
  if (timeline.past.length === 0) return timeline;
  const lastDelta = timeline.past[timeline.past.length - 1];
  const previousProject = applyProjectDelta(timeline.current, lastDelta, 'backward');
  return {
    ...timeline,
    current: previousProject,
    past: timeline.past.slice(0, -1),
    future: [lastDelta, ...timeline.future].slice(0, timeline.maxEntries),
    activeCoalesceKey: null,
  };
}

export function redoProjectDelta(timeline: DeltaHistoryTimeline): DeltaHistoryTimeline {
  if (timeline.future.length === 0) return timeline;
  const nextDelta = timeline.future[0];
  const restoredProject = applyProjectDelta(timeline.current, nextDelta, 'forward');
  return {
    ...timeline,
    current: restoredProject,
    past: [...timeline.past, nextDelta].slice(-timeline.maxEntries),
    future: timeline.future.slice(1),
    activeCoalesceKey: null,
  };
}

/**
 * Estimates changed-node footprint of a delta entry (useful for telemetry & tests
 * proving O(changed nodes) memory scaling vs O(total project nodes)).
 */
export function countDeltaTouchedNodes(delta: ProjectDelta): number {
  let count = 0;
  for (const page of delta.pages) {
    if (page.documentDelta) {
      count += page.documentDelta.addedOrNextNodes.length + page.documentDelta.removedOrPreviousNodes.length;
    } else if (page.afterPage) {
      count += page.afterPage.document.nodes.length;
    } else if (page.beforePage) {
      count += page.beforePage.document.nodes.length;
    }
  }
  return count;
}

/**
 * Validates that a candidate history entry is a well-formed ProjectDelta
 * and does not smuggle a disallowed project identity (e.g. Component Canvas buffer).
 */
export function isProjectDeltaEntry(
  value: unknown,
  options?: { disallowedProjectId?: string },
): value is ProjectDelta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || candidate.id.length === 0) return false;
  if (!Array.isArray(candidate.pages) || !Array.isArray(candidate.components)) return false;
  // Reject full FolioProject snapshots passed into delta stacks.
  if ('format' in candidate || 'formatVersion' in candidate) return false;

  const disallowedId = options?.disallowedProjectId;
  const isValidMeta = (meta: unknown): boolean => {
    if (meta === undefined) return true;
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return false;
    const record = meta as Record<string, unknown>;
    if (typeof record.id !== 'string' || record.id.length === 0) return false;
    if (disallowedId && record.id === disallowedId) return false;
    return typeof record.name === 'string' && typeof record.createdAt === 'string' && typeof record.updatedAt === 'string';
  };
  if (!isValidMeta(candidate.metadataBefore) || !isValidMeta(candidate.metadataAfter)) {
    return false;
  }

  for (const entry of candidate.pages) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (
      (item.kind !== 'added' && item.kind !== 'removed' && item.kind !== 'updated') ||
      typeof item.pageId !== 'string' ||
      item.pageId.length === 0
    ) {
      return false;
    }
  }

  for (const entry of candidate.components) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (
      (item.kind !== 'added' && item.kind !== 'removed' && item.kind !== 'updated') ||
      typeof item.componentId !== 'string' ||
      item.componentId.length === 0
    ) {
      return false;
    }
  }

  return true;
}
