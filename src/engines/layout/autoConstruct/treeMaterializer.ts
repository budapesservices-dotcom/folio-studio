import { createFrameNode } from '../../../core/document/factory';
import type {
  DesignNode,
  FrameNode,
  GroupNode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutMode,
  NodeLayoutChildConfig,
  NodeLayoutConfig,
} from '../../../core/document/types';
import { normalizeChildForGrid } from '../childNormalization';
import { shouldPromoteChildToFillWidth } from './structureInference';
import type {
  AutoLayoutBounds,
  AutoLayoutConstructedGroup,
  InferredLayoutNode,
  SynthesizedLayoutContainer,
} from './types';

export interface MaterializeSubtreeOptions {
  readonly idPrefix: string;
  readonly parentId: string;
  readonly parentDirection?: LayoutDirection;
  readonly parentContentBounds?: AutoLayoutBounds;
  readonly previousParentMode?: LayoutMode;
  readonly existingIds: ReadonlySet<string>;
  readonly createFrameId?: (index: number, direction: LayoutDirection) => string;
  /** Container type for synthesized wrappers ('frame' default; 'group' when unifying Group workflow). */
  readonly wrapperContainerType?: 'frame' | 'group';
  /** Mutable counter shared across recursive calls for deterministic sequential numbering. */
  readonly counter?: { value: number };
}

export interface MaterializedSubtreeResult {
  /** Direct children to place inside `parentId` (may be leaves or synthesized wrapper containers). */
  readonly topLevelNodes: DesignNode[];
  /** All nodes in canonical parent-before-child paint order (wrappers followed immediately by their descendants). */
  readonly orderedTreeNodes: DesignNode[];
  /** All newly synthesized wrapper FrameNodes (populated when `wrapperContainerType !== 'group'`). */
  readonly synthesizedFrames: FrameNode[];
  /** All newly synthesized wrapper containers (FrameNodes or GroupNodes). */
  readonly synthesizedContainers: SynthesizedLayoutContainer[];
  /** Constructed group metadata for preview / diagnostics. */
  readonly groups: AutoLayoutConstructedGroup[];
  /** Map of leaf nodeId -> updated leaf node (with new parentId / layoutChild). */
  readonly leafNodeMap: Map<string, DesignNode>;
}

function allocateFrameId(
  options: MaterializeSubtreeOptions,
  index: number,
  direction: LayoutDirection,
  tagOverride?: string,
): string {
  const baseId = options.createFrameId
    ? options.createFrameId(index, direction)
    : `${options.idPrefix}-autolayout-${
        tagOverride ?? (direction === 'row' || direction === 'row-reverse' ? 'row' : 'col')
      }-${index + 1}`;
  if (!options.existingIds.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (options.existingIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

export function createTransparentWrapperFrame(
  id: string,
  parentId: string | undefined,
  name: string,
  bounds: AutoLayoutBounds,
  layout: NodeLayoutConfig,
  layoutChild?: NodeLayoutChildConfig,
): FrameNode {
  const base = createFrameNode(bounds.x, bounds.y, bounds.width, bounds.height, { name });
  return {
    ...base,
    id,
    name,
    ...(parentId !== undefined ? { parentId } : {}),
    x: bounds.x,
    y: bounds.y,
    width: Math.max(1, bounds.width),
    height: Math.max(1, bounds.height),
    clipContent: false,
    style: {
      fill: 'transparent',
      stroke: '#00000000',
      strokeWidth: 0,
      radius: 0,
    },
    layout,
    ...(layoutChild ? { layoutChild } : {}),
  };
}

export function createTransparentWrapperGroup(
  id: string,
  parentId: string | undefined,
  name: string,
  bounds: AutoLayoutBounds,
  layout: NodeLayoutConfig,
  layoutChild?: NodeLayoutChildConfig,
  onCanvas = true,
): GroupNode {
  return {
    id,
    type: 'group',
    name,
    ...(parentId !== undefined ? { parentId } : {}),
    x: bounds.x,
    y: bounds.y,
    width: Math.max(1, bounds.width),
    height: Math.max(1, bounds.height),
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas,
    layout,
    ...(layoutChild ? { layoutChild } : {}),
  };
}

function createWrapperContainer(
  containerType: 'frame' | 'group',
  id: string,
  parentId: string | undefined,
  name: string,
  bounds: AutoLayoutBounds,
  layout: NodeLayoutConfig,
  layoutChild?: NodeLayoutChildConfig,
): SynthesizedLayoutContainer {
  return containerType === 'group'
    ? createTransparentWrapperGroup(id, parentId, name, bounds, layout, layoutChild)
    : createTransparentWrapperFrame(id, parentId, name, bounds, layout, layoutChild);
}

function applyChildOverrides(
  node: DesignNode,
  parentId: string,
  alignSelf?: LayoutAlignItems,
  promoteFillWidth?: boolean,
): DesignNode {
  const needsAlignSelf = alignSelf !== undefined;
  const needsFill = Boolean(promoteFillWidth);
  if (!needsAlignSelf && !needsFill) {
    return node.parentId === parentId ? node : { ...node, parentId };
  }
  const nextLayoutChild: NodeLayoutChildConfig = {
    ...(node.layoutChild ?? {}),
    ...(needsAlignSelf ? { alignSelf } : {}),
    ...(needsFill ? { widthMode: 'fill' as const } : {}),
  };
  return {
    ...node,
    parentId,
    layoutChild: nextLayoutChild,
  };
}

function getChildOverrideKey(child: InferredLayoutNode, index: number): string {
  if (child.kind === 'leaf') return child.nodeId;
  if (child.kind === 'overlay') return `overlay:${child.baseNodeId}`;
  return `${child.kind}:${index}`;
}

/**
 * Materializes a list of `InferredLayoutNode` children inside `options.parentId`,
 * synthesizing transparent nested Flex, Grid, Overlay, or local Freeform wrapper
 * containers only where structurally required (never wrapping single leaves).
 */
export function materializeInferredChildren(
  children: readonly InferredLayoutNode[],
  options: MaterializeSubtreeOptions,
  childAlignSelfMap?: Readonly<Record<string, LayoutAlignItems>>,
): MaterializedSubtreeResult {
  const counter = options.counter ?? { value: 0 };
  const containerType = options.wrapperContainerType ?? 'frame';
  const usedIds = new Set<string>(options.existingIds);
  const topLevelNodes: DesignNode[] = [];
  const orderedTreeNodes: DesignNode[] = [];
  const synthesizedFrames: FrameNode[] = [];
  const synthesizedContainers: SynthesizedLayoutContainer[] = [];
  const groups: AutoLayoutConstructedGroup[] = [];
  const leafNodeMap = new Map<string, DesignNode>();

  const pushWrapper = (wrapper: SynthesizedLayoutContainer) => {
    synthesizedContainers.push(wrapper);
    if (wrapper.type === 'frame') {
      synthesizedFrames.push(wrapper);
    }
    topLevelNodes.push(wrapper);
    orderedTreeNodes.push(wrapper);
  };

  const parentBounds = options.parentContentBounds;
  const hasNarrowerSibling =
    parentBounds !== undefined &&
    children.some((c) => c.bounds.width < parentBounds.width - 4);

  for (let idx = 0; idx < children.length; idx += 1) {
    const child = children[idx];
    const alignSelf = childAlignSelfMap?.[getChildOverrideKey(child, idx)];

    if (child.kind === 'leaf') {
      const promoteFill =
        parentBounds !== undefined &&
        options.parentDirection !== undefined &&
        shouldPromoteChildToFillWidth(
          child.node,
          options.parentDirection,
          parentBounds,
          children.length,
          hasNarrowerSibling,
        );
      const updated = applyChildOverrides(child.node, options.parentId, alignSelf, promoteFill);
      topLevelNodes.push(updated);
      orderedTreeNodes.push(updated);
      leafNodeMap.set(updated.id, updated);
      continue;
    }

    if (child.kind === 'overlay' || child.kind === 'freeform') {
      const seq = counter.value;
      counter.value += 1;
      const tag = child.kind === 'overlay' ? 'overlay' : 'freeform';
      const frameId = allocateFrameId(
        { ...options, existingIds: usedIds },
        seq,
        'column',
        tag,
      );
      usedIds.add(frameId);

      const wrapperName =
        child.kind === 'overlay' ? `Overlay ${seq + 1}` : `Freeform ${seq + 1}`;
      const wrapperLayout: NodeLayoutConfig = {
        mode: 'none',
        direction: 'column',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        structuredOrigin: child.kind,
      };
      const wrapperLayoutChild: NodeLayoutChildConfig = {
        widthMode: 'fixed',
        heightMode: 'fixed',
        ...(alignSelf !== undefined ? { alignSelf } : {}),
      };
      const wrapperNode = createWrapperContainer(
        containerType,
        frameId,
        options.parentId,
        wrapperName,
        child.bounds,
        wrapperLayout,
        wrapperLayoutChild,
      );

      pushWrapper(wrapperNode);

      // A Freeform wrapper may contain locally structured Flex/Grid clusters.
      // Recurse instead of flattening those clusters back into plain leaves.
      const subResult = materializeInferredChildren(child.children, {
        ...options,
        parentId: frameId,
        parentDirection: undefined,
        parentContentBounds: child.bounds,
        existingIds: usedIds,
        counter,
      });
      for (const nested of subResult.synthesizedContainers) {
        usedIds.add(nested.id);
        synthesizedContainers.push(nested);
        if (nested.type === 'frame') synthesizedFrames.push(nested);
      }
      orderedTreeNodes.push(...subResult.orderedTreeNodes);
      subResult.leafNodeMap.forEach((node, id) => leafNodeMap.set(id, node));

      const memberIds = subResult.topLevelNodes.map((node) => node.id);
      groups.push({
        id: frameId,
        name: wrapperName,
        mode: 'none',
        structureKind: child.kind,
        direction: 'column',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        alignItems: 'start',
        justifyContent: 'start',
        bounds: child.bounds,
        childIds: memberIds,
        isSynthesizedWrapper: true,
      });
      groups.push(...subResult.groups);
      continue;
    }

    if (child.kind === 'grid') {
      const seq = counter.value;
      counter.value += 1;
      const frameId = allocateFrameId(
        { ...options, existingIds: usedIds },
        seq,
        'row',
        'grid',
      );
      usedIds.add(frameId);

      const wrapperName = `Grid ${seq + 1}`;
      const wrapperLayout: NodeLayoutConfig = {
        mode: 'grid',
        direction: 'row',
        gridColumnsMode: 'fixed',
        gridColumns: child.columns,
        gridRowsMode: 'auto',
        ...(child.rows !== undefined ? { gridRows: child.rows } : {}),
        gap: child.columnGap,
        columnGap: child.columnGap,
        rowGap: child.rowGap,
        alignItems: 'stretch',
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        structuredOrigin: 'grid',
      };
      const spansParentWidth =
        parentBounds !== undefined &&
        options.parentDirection === 'column' &&
        Math.abs(child.bounds.x - parentBounds.x) <= 2 &&
        Math.abs(child.bounds.x + child.bounds.width - (parentBounds.x + parentBounds.width)) <= 2;

      const wrapperNode = createWrapperContainer(
        containerType,
        frameId,
        options.parentId,
        wrapperName,
        child.bounds,
        wrapperLayout,
        {
          widthMode:
            options.parentDirection === undefined
              ? 'fixed'
              : spansParentWidth
                ? 'fill'
                : 'fixed',
          heightMode: options.parentDirection === undefined ? 'fixed' : 'hug',
          ...(alignSelf !== undefined ? { alignSelf } : {}),
        },
      );

      pushWrapper(wrapperNode);

      const subResult = materializeInferredChildren(child.children, {
        ...options,
        parentId: frameId,
        parentDirection: 'row',
        parentContentBounds: child.bounds,
        existingIds: usedIds,
        counter,
      });

      const normalizedGridOrder: DesignNode[] = [];
      for (const n of subResult.orderedTreeNodes) {
        if (n.parentId === frameId) {
          const norm = normalizeChildForGrid(n, {
            fromDifferentParent: false,
            previousParentMode: options.previousParentMode ?? 'none',
          });
          normalizedGridOrder.push(norm);
          if (subResult.leafNodeMap.has(norm.id)) {
            leafNodeMap.set(norm.id, norm);
          }
        } else {
          normalizedGridOrder.push(n);
          if (subResult.leafNodeMap.has(n.id)) {
            leafNodeMap.set(n.id, n);
          }
        }
      }

      subResult.synthesizedContainers.forEach((c) => {
        usedIds.add(c.id);
        synthesizedContainers.push(c);
        if (c.type === 'frame') {
          synthesizedFrames.push(c);
        }
      });
      orderedTreeNodes.push(...normalizedGridOrder);
      groups.push(
        {
          id: frameId,
          name: wrapperName,
          mode: 'grid',
          structureKind: 'grid',
          direction: 'row',
          gap: child.columnGap,
          padding: { top: 0, right: 0, bottom: 0, left: 0 },
          alignItems: 'stretch',
          justifyContent: 'start',
          bounds: child.bounds,
          childIds: subResult.topLevelNodes.map((n) => n.id),
          isSynthesizedWrapper: true,
        },
        ...subResult.groups,
      );
      continue;
    }

    // Nested Flex group
    const seq = counter.value;
    counter.value += 1;
    const isRow = child.direction === 'row' || child.direction === 'row-reverse';
    const frameId = allocateFrameId(
      { ...options, existingIds: usedIds },
      seq,
      child.direction,
    );
    usedIds.add(frameId);

    const wrapperName = isRow ? `Row ${seq + 1}` : `Column ${seq + 1}`;
    const wrapperLayout: NodeLayoutConfig = {
      mode: 'flex',
      direction: child.direction,
      wrap: 'nowrap',
      justifyContent: child.justifyContent,
      alignItems: child.alignItems,
      gap: child.gap,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      structuredOrigin: 'flex',
    };

    const spansParentWidth =
      parentBounds !== undefined &&
      (options.parentDirection === 'column' || options.parentDirection === 'column-reverse') &&
      Math.abs(child.bounds.x - parentBounds.x) <= 2 &&
      Math.abs(child.bounds.x + child.bounds.width - (parentBounds.x + parentBounds.width)) <= 2;

    const spansParentHeight =
      parentBounds !== undefined &&
      (options.parentDirection === 'row' || options.parentDirection === 'row-reverse') &&
      Math.abs(child.bounds.y - parentBounds.y) <= 2 &&
      Math.abs(child.bounds.y + child.bounds.height - (parentBounds.y + parentBounds.height)) <= 2;

    const isSpaceBetween = child.justifyContent === 'space-between';
    const isFreeformSlot = options.parentDirection === undefined;
    const widthMode: NodeLayoutChildConfig['widthMode'] = isFreeformSlot
      ? 'fixed'
      : isRow && isSpaceBetween
        ? spansParentWidth
          ? 'fill'
          : 'fixed'
        : spansParentWidth && hasNarrowerSibling
          ? 'fill'
          : 'hug';
    const heightMode: NodeLayoutChildConfig['heightMode'] = isFreeformSlot
      ? 'fixed'
      : !isRow && isSpaceBetween
        ? spansParentHeight
          ? 'fill'
          : 'fixed'
        : 'hug';

    const wrapperNode = createWrapperContainer(
      containerType,
      frameId,
      options.parentId,
      wrapperName,
      child.bounds,
      wrapperLayout,
      {
        widthMode,
        heightMode,
        ...(alignSelf !== undefined ? { alignSelf } : {}),
      },
    );

    pushWrapper(wrapperNode);

    const subResult = materializeInferredChildren(
      child.children,
      {
        ...options,
        parentId: frameId,
        parentDirection: child.direction,
        parentContentBounds: child.bounds,
        existingIds: usedIds,
        counter,
      },
      child.childAlignSelf,
    );

    subResult.synthesizedContainers.forEach((c) => {
      usedIds.add(c.id);
      synthesizedContainers.push(c);
      if (c.type === 'frame') {
        synthesizedFrames.push(c);
      }
    });
    orderedTreeNodes.push(...subResult.orderedTreeNodes);
    subResult.leafNodeMap.forEach((node, id) => leafNodeMap.set(id, node));

    groups.push(
      {
        id: frameId,
        name: wrapperName,
        mode: 'flex',
        structureKind: 'flex',
        direction: child.direction,
        gap: child.gap,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        alignItems: child.alignItems,
        justifyContent: child.justifyContent,
        bounds: child.bounds,
        childIds: subResult.topLevelNodes.map((n) => n.id),
        isSynthesizedWrapper: true,
      },
      ...subResult.groups,
    );
  }

  return {
    topLevelNodes,
    orderedTreeNodes,
    synthesizedFrames,
    synthesizedContainers,
    groups,
    leafNodeMap,
  };
}

/**
 * Expands `orderedNodes` so any node that already owns descendants in `sourceNodes`
 * is followed immediately by its existing descendants in original paint order.
 * Also returns the set of all attached descendant IDs so callers avoid duplicating them.
 */
export function attachExistingDescendants(
  orderedNodes: readonly DesignNode[],
  sourceNodes: readonly DesignNode[],
): { readonly expanded: DesignNode[]; readonly descendantIds: Set<string> } {
  const orderedIdSet = new Set(orderedNodes.map((n) => n.id));
  const childrenByParent = new Map<string, DesignNode[]>();
  for (const node of sourceNodes) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node);
    childrenByParent.set(node.parentId, list);
  }

  const expanded: DesignNode[] = [];
  const descendantIds = new Set<string>();
  const visited = new Set<string>();

  const pushDescendants = (parentId: string) => {
    const kids = childrenByParent.get(parentId);
    if (!kids) return;
    for (const kid of kids) {
      if (orderedIdSet.has(kid.id) || visited.has(kid.id)) continue;
      visited.add(kid.id);
      descendantIds.add(kid.id);
      expanded.push(kid);
      pushDescendants(kid.id);
    }
  };

  for (const node of orderedNodes) {
    expanded.push(node);
    pushDescendants(node.id);
  }

  return { expanded, descendantIds };
}
