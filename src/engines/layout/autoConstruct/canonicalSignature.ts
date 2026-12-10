import { resolveDesignTokenValue } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  DesignTokenDefinition,
  DesignTokenValue,
} from '../../../core/document/types';

export const AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX = 'al-sig-v2:';
export const SELECTION_SOURCE_SIGNATURE_PREFIX = 'sl-sig-v2:';

/**
 * Deterministic canonical serializer for persistent node & token snapshots.
 * Produces identical output regardless of object key insertion order and
 * treats omitted keys identically to keys explicitly assigned `undefined`.
 */
export function serializeCanonicalValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  const kind = typeof value;
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number') {
    if (Object.is(value, -0)) return '0';
    if (Number.isNaN(value)) return '"[NaN]"';
    if (!Number.isFinite(value)) return (value as number) > 0 ? '"[Infinity]"' : '"[-Infinity]"';
    return String(value);
  }
  if (kind === 'bigint') return JSON.stringify(`${value}n`);
  if (kind !== 'object') return 'null';

  const obj = value as object;
  if (seen.has(obj)) return '"[Circular]"';
  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      return `[${obj.map((item) => serializeCanonicalValue(item, seen)).join(',')}]`;
    }
    if (obj instanceof Date) {
      return JSON.stringify(obj.toISOString());
    }
    if (obj instanceof Set) {
      const items = [...obj].map((item) => serializeCanonicalValue(item, seen)).sort();
      return `Set[${items.join(',')}]`;
    }
    if (obj instanceof Map) {
      const entries = [...obj.entries()]
        .map(([k, v]) => `${serializeCanonicalValue(k, seen)}:${serializeCanonicalValue(v, seen)}`)
        .sort();
      return `Map{${entries.join(',')}}`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const propValue = record[key];
      if (propValue === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${serializeCanonicalValue(propValue, seen)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Builds a deterministic snapshot of all Design Tokens bound by `scopedNodes`
 * (including alias resolution chains and resolved values for the active theme).
 */
export function buildRelevantTokenSnapshot(
  scopedNodes: readonly DesignNode[],
  tokens?: DesignTokenCollection,
  options?: { readonly alwaysIncludeActiveTheme?: boolean },
): unknown {
  const boundTokenIdSet = new Set<string>();
  for (const node of scopedNodes) {
    if (!node.tokenBindings) continue;
    for (const tokenId of Object.values(node.tokenBindings)) {
      if (typeof tokenId === 'string' && tokenId.length > 0) {
        boundTokenIdSet.add(tokenId);
      }
    }
  }

  const boundTokenIds = [...boundTokenIdSet].sort();
  if (boundTokenIds.length === 0) {
    if (options?.alwaysIncludeActiveTheme) {
      return {
        hasCollection: Boolean(tokens),
        activeThemeId: tokens?.activeThemeId ?? null,
        entries: [],
      };
    }
    return null;
  }

  if (!tokens) {
    return {
      hasCollection: false,
      boundTokenIds,
    };
  }

  const byId = new Map<string, DesignTokenDefinition>(tokens.tokens.map((t) => [t.id, t]));
  const activeThemeId = tokens.activeThemeId;

  const entries = boundTokenIds.map((tokenId) => {
    const resolution = resolveDesignTokenValue(tokens, tokenId, activeThemeId);
    const chainDefinitions: Array<DesignTokenDefinition | null> = [];
    const visited = new Set<string>();
    let cursorId: string | null = tokenId;

    while (cursorId && !visited.has(cursorId)) {
      visited.add(cursorId);
      const def: DesignTokenDefinition | null = byId.get(cursorId) ?? null;
      chainDefinitions.push(def);
      if (!def) break;
      const activeVal: DesignTokenValue = def.themeValues?.[activeThemeId] ?? def.value;
      cursorId = activeVal.kind === 'alias' ? activeVal.tokenId : null;
    }

    return {
      tokenId,
      resolution: resolution.ok
        ? {
            ok: true,
            category: resolution.category,
            rawValue: resolution.rawValue,
            numericValue: resolution.numericValue,
            cssValue: resolution.cssValue,
            chain: resolution.chain,
          }
        : {
            ok: false,
            code: resolution.code,
          },
      chainDefinitions,
    };
  });

  return {
    hasCollection: true,
    activeThemeId,
    entries,
  };
}

export function collectVisibleSubtreeNodes(
  nodes: readonly DesignNode[],
  container: DesignNode,
  visibleDirectChildren: readonly DesignNode[],
): DesignNode[] {
  const result: DesignNode[] = [container, ...visibleDirectChildren];
  if (visibleDirectChildren.length === 0) return result;

  const childrenByParent = new Map<string, DesignNode[]>();
  for (const node of nodes) {
    if (!node.parentId || !node.visible || node.onCanvas === false) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node);
    childrenByParent.set(node.parentId, list);
  }

  const visitedIds = new Set<string>(result.map((n) => n.id));
  const queue: string[] = visibleDirectChildren.map((n) => n.id);

  while (queue.length > 0) {
    const parentId = queue.shift()!;
    const kids = childrenByParent.get(parentId);
    if (!kids) continue;
    for (const node of kids) {
      if (!visitedIds.has(node.id)) {
        visitedIds.add(node.id);
        result.push(node);
        queue.push(node.id);
      }
    }
  }

  return result;
}

export function isValidAutoLayoutSourceSignature(signature: unknown): signature is string {
  return (
    typeof signature === 'string' &&
    signature.startsWith(AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX) &&
    signature.length > AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX.length
  );
}

export function isValidSelectionSourceSignature(signature: unknown): signature is string {
  return (
    typeof signature === 'string' &&
    signature.startsWith(SELECTION_SOURCE_SIGNATURE_PREFIX) &&
    signature.length > SELECTION_SOURCE_SIGNATURE_PREFIX.length
  );
}

/**
 * Computes a deterministic canonical fingerprint of a source container,
 * all visible direct children that would be replaced on commit (every persistent
 * property: geometry, style, typography, rotation, metadata, token bindings, and
 * full layout configuration), plus the resolved Design Tokens affecting them.
 */
export function computeAutoLayoutSourceSignature(
  nodes: readonly DesignNode[],
  containerId: string,
  tokens?: DesignTokenCollection,
): string | null {
  const container = nodes.find((n) => n.id === containerId);
  if (!container) return null;

  const visibleDirectChildren = nodes.filter(
    (n) => n.parentId === containerId && n.visible && n.onCanvas !== false,
  );
  const scopedNodes = collectVisibleSubtreeNodes(nodes, container, visibleDirectChildren);
  const tokenSnapshot = buildRelevantTokenSnapshot(scopedNodes, tokens);

  return `${AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX}${serializeCanonicalValue({
    container,
    visibleDirectChildren,
    tokens: tokenSnapshot,
  })}`;
}

function getValidParentId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | undefined {
  const pid = node.parentId;
  return pid && pid !== node.id && nodeById.has(pid) ? pid : undefined;
}

function collectAllSubtreeNodesInPaintOrder(
  seedIds: readonly string[],
  childrenByParent: ReadonlyMap<string, readonly DesignNode[]>,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  const collected: DesignNode[] = [];
  const visited = new Set<string>();

  const walk = (id: string) => {
    if (visited.has(id)) return;
    const node = nodeById.get(id);
    if (!node) return;
    visited.add(id);
    collected.push(node);
    const children = childrenByParent.get(id);
    if (!children) return;
    for (const child of children) {
      walk(child.id);
    }
  };

  for (const id of seedIds) {
    walk(id);
  }
  return collected;
}

/**
 * Computes a comprehensive deterministic canonical source signature for Freeform-to-Structured
 * selection conversion, protecting against stale previews whenever ANY persisted property or
 * layout-affecting context changes:
 * - Selected roots and ALL descendants (including hidden/off-canvas descendants) with every persisted field.
 * - Relative paint order of selected roots and affected parent children.
 * - Full ancestor chains up to the root canvas (parent size, padding, gap, alignment, clipping, layout).
 * - All siblings (and their subtrees) inside affected parent containers (including Auto-Layout ancestors
 *   where sibling sizing impacts available space, wrapping, or alignment), while excluding unrelated
 *   top-level nodes on the Freeform root canvas unless they clip-mask a selected root.
 * - External siblings whose `clipMaskBaseId` references a selected root.
 * - Relevant Design Tokens (full alias chain + resolved values) and active theme ID.
 */
export function computeSelectionSourceSignature(
  nodes: readonly DesignNode[],
  rootIds: readonly string[],
  tokens?: DesignTokenCollection,
): string {
  const nodeById = new Map<string, DesignNode>();
  const paintOrderIndex = new Map<string, number>();
  const childrenByParent = new Map<string, DesignNode[]>();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    nodeById.set(node.id, node);
    paintOrderIndex.set(node.id, i);
  }
  for (const node of nodes) {
    const pid = getValidParentId(node, nodeById);
    if (!pid) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(node);
    childrenByParent.set(pid, list);
  }

  // Canonicalize selected roots in live paint order (missing IDs recorded explicitly so deletions invalidate)
  const presentRootIds: string[] = [];
  const missingRootIds: string[] = [];
  for (const id of rootIds) {
    if (nodeById.has(id)) presentRootIds.push(id);
    else missingRootIds.push(id);
  }
  presentRootIds.sort((a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0));
  const selectedRootIdSet = new Set(presentRootIds);

  // 1. Selected roots + ALL their descendants (every persisted property)
  const selectedSubtreeNodes = collectAllSubtreeNodesInPaintOrder(
    presentRootIds,
    childrenByParent,
    nodeById,
  );
  const selectedSubtreeIdSet = new Set(selectedSubtreeNodes.map((n) => n.id));

  // 2. Relevant ancestors for every selected root + common parent
  const ancestorIdsOrdered: string[] = [];
  const ancestorIdSet = new Set<string>();
  const affectedParentIdsForSiblings = new Set<string>();

  for (const rootId of presentRootIds) {
    const rootNode = nodeById.get(rootId);
    if (!rootNode) continue;
    let cursorPid = getValidParentId(rootNode, nodeById);
    const seenChain = new Set<string>([rootId]);
    let isDirectParent = true;
    while (cursorPid && !seenChain.has(cursorPid)) {
      seenChain.add(cursorPid);
      if (!ancestorIdSet.has(cursorPid)) {
        ancestorIdSet.add(cursorPid);
        ancestorIdsOrdered.push(cursorPid);
      }
      const ancNode = nodeById.get(cursorPid);
      // Include siblings of any direct parent container OR any Auto-Layout ancestor
      if (
        isDirectParent ||
        (ancNode?.layout && ancNode.layout.mode !== 'none')
      ) {
        affectedParentIdsForSiblings.add(cursorPid);
      }
      isDirectParent = false;
      cursorPid = ancNode ? getValidParentId(ancNode, nodeById) : undefined;
    }
  }

  ancestorIdsOrdered.sort((a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0));
  const ancestorNodes = ancestorIdsOrdered
    .map((id) => nodeById.get(id))
    .filter((n): n is DesignNode => n !== undefined);

  // 3. Siblings inside affected parent containers (including their subtrees when parent is Auto-Layout)
  // Note: Unrelated top-level nodes on the Freeform root canvas (`parentId == null`) are NOT included
  // unless they clip-mask one of the selected roots, preventing over-invalidation on unrelated edits.
  const affectedSiblingSeedIds: string[] = [];
  const affectedSiblingSeedSet = new Set<string>();
  const parentChildOrderSnapshots: Array<{ parentId: string; childIds: string[] }> = [];

  const sortedAffectedParentIds = [...affectedParentIdsForSiblings].sort(
    (a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0),
  );
  for (const pid of sortedAffectedParentIds) {
    const kids = childrenByParent.get(pid) ?? [];
    parentChildOrderSnapshots.push({
      parentId: pid,
      childIds: kids.map((k) => k.id),
    });
    for (const kid of kids) {
      if (selectedSubtreeIdSet.has(kid.id) || ancestorIdSet.has(kid.id)) continue;
      if (!affectedSiblingSeedSet.has(kid.id)) {
        affectedSiblingSeedSet.add(kid.id);
        affectedSiblingSeedIds.push(kid.id);
      }
    }
  }
  affectedSiblingSeedIds.sort(
    (a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0),
  );

  // For Auto-Layout ancestors, include sibling subtrees too (nested Hug children change sibling size!).
  const affectedSiblingNodes: DesignNode[] = [];
  const affectedSiblingVisited = new Set<string>();
  for (const sibId of affectedSiblingSeedIds) {
    const sibNode = nodeById.get(sibId);
    if (!sibNode) continue;
    const parentNode = sibNode.parentId ? nodeById.get(sibNode.parentId) : undefined;
    const parentIsAutoLayout = Boolean(parentNode?.layout && parentNode.layout.mode !== 'none');
    if (parentIsAutoLayout) {
      const subtree = collectAllSubtreeNodesInPaintOrder([sibId], childrenByParent, nodeById);
      for (const n of subtree) {
        if (!affectedSiblingVisited.has(n.id)) {
          affectedSiblingVisited.add(n.id);
          affectedSiblingNodes.push(n);
        }
      }
    } else if (!affectedSiblingVisited.has(sibId)) {
      affectedSiblingVisited.add(sibId);
      affectedSiblingNodes.push(sibNode);
    }
  }

  // 4. External layers clipped to any selected root (affected by clipMaskBaseId rebinding)
  const externalClippedNodes = nodes.filter(
    (n) =>
      !selectedSubtreeIdSet.has(n.id) &&
      !ancestorIdSet.has(n.id) &&
      !affectedSiblingVisited.has(n.id) &&
      n.clipMaskBaseId !== undefined &&
      selectedRootIdSet.has(n.clipMaskBaseId),
  );

  // 5. Relevant Design Tokens & active theme across the entire affected scope
  const allScopedNodes: DesignNode[] = [
    ...selectedSubtreeNodes,
    ...ancestorNodes,
    ...affectedSiblingNodes,
    ...externalClippedNodes,
  ];
  const tokenSnapshot = buildRelevantTokenSnapshot(allScopedNodes, tokens, {
    alwaysIncludeActiveTheme: true,
  });

  const payload = serializeCanonicalValue({
    requestedRootIds: [...rootIds],
    presentRootIds,
    missingRootIds,
    selectedSubtreeNodes,
    ancestorNodes,
    parentChildOrderSnapshots,
    affectedSiblingNodes,
    externalClippedNodes,
    tokens: tokenSnapshot,
  });

  return `${SELECTION_SOURCE_SIGNATURE_PREFIX}${payload}`;
}
