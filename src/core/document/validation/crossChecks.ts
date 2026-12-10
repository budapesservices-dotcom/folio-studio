import type {
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
} from '../types';
import { isOverrideFieldCompatibleWithNodeType } from '../components';
import { validateNodeTokenBindings } from '../tokens';
import {
  deeplyFrozenObjects,
  validatedFrozenComponentsContext,
  validatedFrozenPagesContext,
} from './primitives';

const MAX_COMPONENT_NESTING_DEPTH = 16;

export function validateComponentInstanceReference(
  node: Extract<DesignNode, { type: 'component-instance' }>,
  ownerLabel: string,
  componentsById: ReadonlyMap<string, ComponentDefinition>,
  masterNodesCache: Map<string, Map<string, DesignNode>>,
): string | null {
  const master = componentsById.get(node.componentId);
  if (!master) {
    return `${ownerLabel} references missing component: ${node.componentId}.`;
  }
  let masterNodesById = masterNodesCache.get(master.id);
  if (!masterNodesById) {
    masterNodesById = new Map(master.document.nodes.map((child) => [child.id, child]));
    masterNodesCache.set(master.id, masterNodesById);
  }
  for (const [childId, override] of Object.entries(node.overrides)) {
    const targetNode = masterNodesById.get(childId);
    if (!targetNode) {
      return `An instance of ${node.componentId} contains an override for a missing master layer.`;
    }
    if (override.text !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) {
      return `An instance of ${node.componentId} overrides "text" on incompatible ${targetNode.type} layer "${targetNode.name}".`;
    }
    if (override.fill !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'fill')) {
      return `An instance of ${node.componentId} overrides "fill" on incompatible ${targetNode.type} layer "${targetNode.name}".`;
    }
  }
  if (node.variantSelection) {
    const axisById = new Map((master.variants ?? []).map((axis) => [axis.id, axis]));
    for (const [axisId, optionId] of Object.entries(node.variantSelection)) {
      const axis = axisById.get(axisId);
      if (!axis) {
        return `An instance of ${node.componentId} selects unknown variant axis "${axisId}".`;
      }
      if (!axis.options.some((opt) => opt.id === optionId)) {
        return `An instance of ${node.componentId} selects unknown option "${optionId}" for variant axis "${axis.name}".`;
      }
    }
  }
  if (node.slotAssignments) {
    const slotById = new Map((master.slots ?? []).map((slot) => [slot.id, slot]));
    for (const [slotId, assignment] of Object.entries(node.slotAssignments)) {
      const slot = slotById.get(slotId);
      if (!slot) {
        return `An instance of ${node.componentId} assigns unknown slot "${slotId}".`;
      }
      const targetNode = masterNodesById.get(slot.targetNodeId);
      if (!targetNode) {
        return `Slot "${slot.name}" on ${node.componentId} references missing master layer "${slot.targetNodeId}".`;
      }
      if (assignment.text !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) {
        return `Slot "${slot.name}" on ${node.componentId} cannot assign "text" to ${targetNode.type} layer "${targetNode.name}".`;
      }
      if (assignment.fill !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'fill')) {
        return `Slot "${slot.name}" on ${node.componentId} cannot assign "fill" to ${targetNode.type} layer "${targetNode.name}".`;
      }
    }
  }
  return null;
}

/**
 * Enforces that nested component instances form a strict Directed Acyclic Graph (DAG)
 * with bounded nesting depth (<= MAX_COMPONENT_NESTING_DEPTH).
 */
export function validateComponentGraphAcyclic(
  components: readonly ComponentDefinition[],
): string | null {
  const byId = new Map(components.map((c) => [c.id, c]));
  // 0 = unvisited, 1 = visiting (active recursion stack), 2 = verified acyclic
  const state = new Map<string, number>();

  const dfs = (compId: string, depth: number, chain: string[]): string | null => {
    if (depth > MAX_COMPONENT_NESTING_DEPTH) {
      return `Component nesting exceeds maximum allowed depth (${MAX_COMPONENT_NESTING_DEPTH}): ${chain.join(' -> ')}.`;
    }
    const status = state.get(compId) ?? 0;
    if (status === 1) {
      return `Circular component nesting detected: ${[...chain, compId].join(' -> ')}.`;
    }
    if (status === 2) return null;

    state.set(compId, 1);
    const comp = byId.get(compId);
    if (comp) {
      for (const node of comp.document.nodes) {
        if (node.type === 'component-instance') {
          if (node.componentId === compId) {
            return `Circular component nesting detected: component "${comp.name}" cannot contain an instance of itself.`;
          }
          const err = dfs(node.componentId, depth + 1, [...chain, compId]);
          if (err) return err;
        }
      }
    }
    state.set(compId, 2);
    return null;
  };

  for (const comp of components) {
    const err = dfs(comp.id, 0, []);
    if (err) return err;
  }
  return null;
}

export function validateComponentCrossChecks(
  component: ComponentDefinition,
  projectDesignTokens: DesignTokenCollection | undefined,
  componentsRef: readonly ComponentDefinition[],
  componentsById: ReadonlyMap<string, ComponentDefinition>,
  masterNodesCache: Map<string, Map<string, DesignNode>>,
): string | null {
  const tokenKey = projectDesignTokens ?? null;
  const isFrozen = deeplyFrozenObjects.has(component as unknown as object);
  const tokensFrozen = projectDesignTokens === undefined || deeplyFrozenObjects.has(projectDesignTokens as unknown as object);
  const componentsFrozen = deeplyFrozenObjects.has(componentsRef as unknown as object);
  if (isFrozen && tokensFrozen && componentsFrozen) {
    const cached = validatedFrozenComponentsContext.get(component as unknown as object);
    if (cached && cached.tokens === tokenKey && cached.components === componentsRef) {
      return null;
    }
  }

  for (let i = 0; i < component.document.nodes.length; i += 1) {
    const node = component.document.nodes[i];
    if (node.type === 'component-instance') {
      const refErr = validateComponentInstanceReference(
        node,
        `Component "${component.name}"`,
        componentsById,
        masterNodesCache,
      );
      if (refErr) return refErr;
    }
    const tokenCheck = validateNodeTokenBindings(node, projectDesignTokens);
    if (!tokenCheck.ok) {
      return `Component "${component.name}": ${tokenCheck.error}`;
    }
  }

  if (isFrozen && tokensFrozen && componentsFrozen) {
    validatedFrozenComponentsContext.set(component as unknown as object, {
      tokens: tokenKey,
      components: componentsRef,
    });
  }
  return null;
}

export function validatePageCrossChecks(
  page: { name: string; document: FolioDocument },
  projectDesignTokens: DesignTokenCollection | undefined,
  componentsRef: readonly ComponentDefinition[],
  componentsById: ReadonlyMap<string, ComponentDefinition>,
  masterNodesCache: Map<string, Map<string, DesignNode>>,
): string | null {
  const tokenKey = projectDesignTokens ?? null;
  const pageFrozen = deeplyFrozenObjects.has(page as unknown as object);
  const tokensFrozen = projectDesignTokens === undefined || deeplyFrozenObjects.has(projectDesignTokens as unknown as object);
  const componentsFrozen = deeplyFrozenObjects.has(componentsRef as unknown as object);
  if (pageFrozen && tokensFrozen && componentsFrozen) {
    const cached = validatedFrozenPagesContext.get(page as unknown as object);
    if (cached && cached.tokens === tokenKey && cached.components === componentsRef) {
      return null;
    }
  }

  const nodes = page.document.nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.tokenBindings !== undefined) {
      const tokenCheck = validateNodeTokenBindings(node, projectDesignTokens);
      if (!tokenCheck.ok) {
        return `Page "${page.name}": ${tokenCheck.error}`;
      }
    }
    if (node.type === 'component-instance') {
      const refErr = validateComponentInstanceReference(
        node,
        'A page',
        componentsById,
        masterNodesCache,
      );
      if (refErr) return refErr;
    }
  }

  if (pageFrozen && tokensFrozen && componentsFrozen) {
    validatedFrozenPagesContext.set(page as unknown as object, {
      tokens: tokenKey,
      components: componentsRef,
    });
  }
  return null;
}
