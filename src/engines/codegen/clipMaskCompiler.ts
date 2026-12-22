import { resolveComponentInstanceNodes } from '../../core/document/components';
import { getEffectiveLayerStates } from '../../core/document/layers';
import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  LogicGraph,
  RigDefinition,
} from '../../core/document/types';
import { buildRoundedRectSvgPath, serializePathPointsToSvgD } from '../../core/document/vector';
import {
  composeTransformAroundPivot,
  hasPersistentVisualTransform,
  invertMatrix,
  matrixToSvgAttribute,
  resolveOriginPointLocal,
} from '../../core/transform';
import { parseSetLayerActionsConfig } from '../prototype/setLayerActions';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import { escapeAttr } from './sanitize';
import {
  getNodeBorderInset,
  mapAlignItems,
  MAX_COMPONENT_RENDER_DEPTH,
  PSEUDO_STATE_ORDER,
  roundCss,
} from './compilerSharedUtils';
import {
  isSurface3DInteractiveActive,
  isSurface3DTiltActive,
} from '../effects3d';

export interface DynamicTransformTargets {
  readonly ids: ReadonlySet<string>;
  readonly hasWildcard: boolean;
}

const TRANSFORM_ANIMATION_PROPERTIES = new Set(['x', 'y', 'rotation', 'scale', 'scaleX', 'scaleY']);

export interface DynamicVisibilityTargets {
  readonly ids: ReadonlySet<string>;
  readonly hasWildcard: boolean;
}

export function collectDynamicTransformTargets(
  graphs: readonly LogicGraph[],
  animations?: readonly AnimationClip[],
  rigs?: readonly RigDefinition[],
): DynamicTransformTargets {
  const ids = new Set<string>();
  let hasWildcard = false;
  for (const graph of graphs) {
    for (const node of graph.nodes) {
      if (node.type !== 'action.set-layer') continue;
      const parsed = parseSetLayerActionsConfig(node.data);
      if (parsed.mode === 'multi') {
        for (const group of parsed.config.targets) {
          const hasTransformProp = group.properties.some((p) => p.property === 'transform');
          if (!hasTransformProp) continue;
          if (group.target.targetMode === 'pipeline') {
            hasWildcard = true;
            continue;
          }
          const targetId = typeof group.target.targetNodeId === 'string' ? group.target.targetNodeId.trim() : '';
          if (targetId) {
            ids.add(targetId);
          } else {
            hasWildcard = true;
          }
        }
        continue;
      }
      if (String(node.data?.property ?? '') !== 'transform') continue;
      if (node.data?.targetMode === 'pipeline') {
        hasWildcard = true;
        continue;
      }
      const targetId = typeof node.data?.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
      if (targetId) {
        ids.add(targetId);
      } else {
        hasWildcard = true;
      }
    }
  }
  if (animations) {
    for (const clip of animations) {
      for (const track of clip.tracks) {
        if (track.keyframes.length === 0) continue;
        if (TRANSFORM_ANIMATION_PROPERTIES.has(track.property) && track.targetNodeId) {
          ids.add(track.targetNodeId);
        }
      }
      for (const binding of clip.motionPaths ?? []) {
        if (binding.targetNodeId) {
          ids.add(binding.targetNodeId);
        }
      }
      if (rigs && rigs.length > 0 && clip.boneTracks && clip.boneTracks.length > 0) {
        for (const bt of clip.boneTracks) {
          if (!bt.keyframes || bt.keyframes.length === 0) continue;
          for (const rig of rigs) {
            let prefix = '';
            if (bt.rigId === rig.id) {
              prefix = '';
            } else if (bt.rigId.endsWith(`__${rig.id}`)) {
              prefix = bt.rigId.slice(0, bt.rigId.length - rig.id.length);
            } else {
              continue;
            }
            for (const b of rig.bindings ?? []) {
              if (b.targetNodeId) {
                ids.add(prefix ? `${prefix}${b.targetNodeId}` : b.targetNodeId);
              }
            }
          }
        }
      }
    }
  }
  return { ids, hasWildcard };
}

export function collectDynamicVisibilityTargets(
  graphs: readonly LogicGraph[],
  components?: readonly ComponentDefinition[],
): DynamicVisibilityTargets {
  const ids = new Set<string>();
  let hasWildcard = false;
  for (const graph of graphs) {
    for (const node of graph.nodes) {
      if (node.type === 'action.set-visible') {
        if (node.data?.targetMode === 'pipeline') {
          hasWildcard = true;
          continue;
        }
        const targetId = typeof node.data?.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
        if (targetId) ids.add(targetId);
        else hasWildcard = true;
        continue;
      }
      if (node.type === 'action.set-variant') {
        if (components) {
          for (const comp of components) {
            for (const axis of comp.variants ?? []) {
              for (const opt of axis.options ?? []) {
                for (const [childId, ov] of Object.entries(opt.overrides ?? {}).sort(([left], [right]) =>\n                  left < right ? -1 : left > right ? 1 : 0,\n                )) {
                  if (ov && typeof ov.visible === 'boolean') {
                    ids.add(childId);
                  }
                }
              }
            }
          }
        } else {
          hasWildcard = true;
        }
        continue;
      }
      if (node.type !== 'action.set-layer') continue;
      const parsed = parseSetLayerActionsConfig(node.data);
      if (parsed.mode === 'multi') {
        for (const group of parsed.config.targets) {
          const hasVisProp = group.properties.some((p) => p.property === 'visible');
          if (!hasVisProp) continue;
          if (group.target.targetMode === 'pipeline') {
            hasWildcard = true;
            continue;
          }
          const targetId = typeof group.target.targetNodeId === 'string' ? group.target.targetNodeId.trim() : '';
          if (targetId) ids.add(targetId);
          else hasWildcard = true;
        }
        continue;
      }
      if (String(node.data?.property ?? '') !== 'visible') continue;
      if (node.data?.targetMode === 'pipeline') {
        hasWildcard = true;
        continue;
      }
      const targetId = typeof node.data?.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
      if (targetId) ids.add(targetId);
      else hasWildcard = true;
    }
  }
  return { ids, hasWildcard };
}

export function hasPseudoStateTransform(node: DesignNode): boolean {
  const overrides = node.stateOverrides;
  if (!overrides) return false;
  for (const stateKey of PSEUDO_STATE_ORDER) {
    const patch = overrides[stateKey];
    if (!patch) continue;
    if (
      (patch.translateY !== undefined && Math.abs(patch.translateY) > 0.01)
      || (patch.scale !== undefined && Math.abs(patch.scale - 1) > 0.001)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when a clipped layer itself can receive a runtime CSS `transform`
 * (via Node Logic Set Transform, Motion Timeline transform tracks, or interactive
 * pseudo-state transforms). Because CSS `clip-path` and `mask` live in the element's
 * pre-transform local space, transforming the masked element directly drags the mask
 * with it and causes the layer to bleed outside its clip base.
 */
export function isClippedNodeDynamicallyTransformed(
  node: DesignNode,
  idPrefix = '',
  dynamicTargets?: DynamicTransformTargets,
): boolean {
  if (hasPseudoStateTransform(node)) return true;
  if (!dynamicTargets) return false;
  if (dynamicTargets.hasWildcard) return true;
  if (dynamicTargets.ids.size === 0) return false;
  const emitted = idPrefix ? `${idPrefix}${node.id}` : node.id;
  return dynamicTargets.ids.has(emitted) || dynamicTargets.ids.has(node.id);
}

export function resolveClipHostMode(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  isInstanceChild = false,
): 'absolute-overlay' | 'flow-wrapper' {
  const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
  const isChildOfAutoLayout = Boolean(parent?.layout && parent.layout.mode !== 'none');
  const explicitPos = node.layoutChild?.position;
  const isOutOfFlow = explicitPos === 'absolute' || explicitPos === 'fixed';
  const isExplicitRelative = !parent && !isInstanceChild && explicitPos === 'relative';
  return (isChildOfAutoLayout && !isOutOfFlow) || isExplicitRelative ? 'flow-wrapper' : 'absolute-overlay';
}

export function resolveClipHostAnchor(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  isInstanceChild = false,
): { x: number; y: number } {
  if (resolveClipHostMode(node, nodeById, isInstanceChild) === 'flow-wrapper') {
    return { x: node.x, y: node.y };
  }
  const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
  if (!parent) return { x: 0, y: 0 };
  if (parent.type === 'path') return { x: parent.x, y: parent.y };
  const borderInset = getNodeBorderInset(parent);
  return { x: parent.x + borderInset.left, y: parent.y + borderInset.top };
}

export function needsClipHostWrapper(
  node: DesignNode,
  nodeById?: ReadonlyMap<string, DesignNode>,
  options?: {
    readonly idPrefix?: string;
    readonly dynamicTransformTargets?: DynamicTransformTargets;
    readonly dynamicVisibilityTargets?: DynamicVisibilityTargets;
    readonly allNodes?: readonly DesignNode[];
  },
): boolean {
  if (!node.clipMaskBaseId || node.onCanvas === false || !nodeById) return false;
  const chain = resolveNodeClipMaskChain(node, nodeById);
  if (chain.length === 0) return false;
  if (
    isAnyClipMaskBaseHidden(chain, options?.allNodes, nodeById)
    && !isAnyClipMaskBaseVisibilityDynamic(
      chain,
      nodeById,
      options?.idPrefix ?? '',
      options?.dynamicVisibilityTargets,
    )
  ) {
    return false;
  }
  if (isSurface3DInteractiveActive(node.surface3d) || isSurface3DTiltActive(node.surface3d)) {
    return true;
  }
  return isClippedNodeDynamicallyTransformed(node, options?.idPrefix ?? '', options?.dynamicTransformTargets);
}

export function buildClipHostCssDeclarations(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  options: {
    readonly maskId?: string;
    readonly isInstanceChild?: boolean;
    readonly omitVectorMaskCss?: boolean;
    readonly containerSize?: { readonly width: number; readonly height: number };
    readonly isMaskBaseDynamic?: boolean;
  } = {},
): string[] {
  const mode = resolveClipHostMode(node, nodeById, options.isInstanceChild === true);
  const declarations: string[] = [];
  if (mode === 'absolute-overlay') {
    declarations.push('position: absolute;');
    declarations.push('inset: 0;');
  } else {
    declarations.push('position: relative;');
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    const parentMode = parent?.layout?.mode ?? 'flex';
    const parentIsRow =
      parentMode === 'flex'
      && (parent?.layout?.direction === 'row' || parent?.layout?.direction === 'row-reverse' || !parent?.layout?.direction);
    const widthMode = node.layoutChild?.widthMode ?? (parentMode === 'grid' ? 'fill' : 'fixed');
    const heightMode = node.layoutChild?.heightMode ?? 'fixed';
    const growWeight = Math.max(1, roundCss(node.layoutChild?.flexGrow ?? 1));
    if (widthMode === 'fill') {
      declarations.push('width: 100%;');
      if (parentIsRow) {
        declarations.push(`flex: ${growWeight} 1 0%;`);
        declarations.push('min-width: 0;');
      } else if (parentMode === 'flex') {
        declarations.push('align-self: stretch;');
      }
    } else if (parentIsRow && parent?.layout && parent.layout.mode === 'flex') {
      declarations.push('flex-shrink: 0;');
    }
    if (heightMode === 'fill') {
      declarations.push('height: 100%;');
      if (!parentIsRow && parentMode === 'flex') {
        declarations.push(`flex: ${growWeight} 1 0%;`);
        declarations.push('min-height: 0;');
      } else if (parent?.layout && parent.layout.mode !== 'none') {
        declarations.push('align-self: stretch;');
      }
    } else if (!parentIsRow && parent?.layout && parent.layout.mode === 'flex') {
      declarations.push('flex-shrink: 0;');
    }
    if (parentMode === 'grid') {
      if (node.layoutChild?.gridColumnSpanFull) {
        declarations.push('grid-column: 1 / -1;');
      } else if (node.layoutChild?.gridColumnSpan && node.layoutChild.gridColumnSpan > 1) {
        declarations.push(`grid-column: span ${Math.round(node.layoutChild.gridColumnSpan)};`);
      }
      if (node.layoutChild?.gridRowSpan && node.layoutChild.gridRowSpan > 1) {
        declarations.push(`grid-row: span ${Math.round(node.layoutChild.gridRowSpan)};`);
      }
    }
    if (node.layoutChild?.alignSelf && node.layoutChild.alignSelf !== 'auto') {
      declarations.push(`align-self: ${mapAlignItems(node.layoutChild.alignSelf)};`);
    }
  }
  declarations.push('pointer-events: none;');

  // In Chromium's GPU compositor, a composited child (`animation: transform` or
  // `will-change: transform`) overflowing an `overflow: visible` SVG-masked host
  // escapes the rasterized mask surface outside the host's border-box. Clipping
  // host overflow to `hidden` whenever an `inside` mask base fits within the host
  // bounds eliminates compositor bleed while preserving full mask geometry inside.
  let canClipHostOverflow = false;
  if (mode === 'absolute-overlay' && node.clipMaskMode !== 'outside' && !options.isMaskBaseDynamic) {
    const base = node.clipMaskBaseId ? nodeById.get(node.clipMaskBaseId) : undefined;
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    if (base) {
      const anchor = resolveClipHostAnchor(node, nodeById, options.isInstanceChild === true);
      let hostW: number | null = null;
      let hostH: number | null = null;
      if (parent && parent.type !== 'group') {
        const inset = getNodeBorderInset(parent);
        hostW = Math.max(0, parent.width - inset.left * 2);
        hostH = Math.max(0, parent.height - inset.top * 2);
      } else if (!parent && options.containerSize) {
        hostW = options.containerSize.width;
        hostH = options.containerSize.height;
      }
      if (hostW !== null && hostH !== null) {
        const rad = ((base.rotation || 0) * Math.PI) / 180;
        const absCos = Math.abs(Math.cos(rad));
        const absSin = Math.abs(Math.sin(rad));
        const rotW = base.width * absCos + base.height * absSin;
        const rotH = base.width * absSin + base.height * absCos;
        const bcx = base.x + base.width / 2 - anchor.x;
        const bcy = base.y + base.height / 2 - anchor.y;
        const minX = bcx - rotW / 2;
        const maxX = bcx + rotW / 2;
        const minY = bcy - rotH / 2;
        const maxY = bcy + rotH / 2;
        const eps = 0.5;
        canClipHostOverflow =
          minX >= -eps && minY >= -eps && maxX <= hostW + eps && maxY <= hostH + eps;
      }
    }
  }
  declarations.push(canClipHostOverflow ? 'overflow: hidden;' : 'overflow: visible;');

  if (node.layoutChild?.zIndex !== undefined) {
    declarations.push(`z-index: ${Math.round(node.layoutChild.zIndex)};`);
  }
  if (!options.omitVectorMaskCss && options.maskId) {
    declarations.push(`mask: url(#${options.maskId});`);
    declarations.push(`-webkit-mask: url(#${options.maskId});`);
    declarations.push('mask-clip: no-clip;');
    declarations.push('-webkit-mask-clip: no-clip;');
  }
  return declarations;
}

function getNonSharedContainerAncestors(
  node: DesignNode,
  base: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  const nodeAncestors = new Set<string>([node.id]);
  let curNodeParent = node.parentId ? nodeById.get(node.parentId) : undefined;
  while (curNodeParent && !nodeAncestors.has(curNodeParent.id)) {
    nodeAncestors.add(curNodeParent.id);
    curNodeParent = curNodeParent.parentId ? nodeById.get(curNodeParent.parentId) : undefined;
  }

  const chain: DesignNode[] = [];
  const visited = new Set<string>([base.id]);
  let curBaseParent = base.parentId ? nodeById.get(base.parentId) : undefined;
  while (curBaseParent && !visited.has(curBaseParent.id)) {
    visited.add(curBaseParent.id);
    if (
      (curBaseParent.type === 'group' || curBaseParent.type === 'frame')
      && !nodeAncestors.has(curBaseParent.id)
    ) {
      chain.push(curBaseParent);
    }
    curBaseParent = curBaseParent.parentId ? nodeById.get(curBaseParent.parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/**
 * Returns container ancestors (`group`/`frame`) of `node` that are NOT ancestors of `base`
 * in outer-to-inner order. When any such ancestor transforms by `T`, the mask applied to
 * `node` moves with `T` unless counter-transformed by `T^-1` inside `<mask>`.
 */
export function getNonSharedNodeAncestors(
  node: DesignNode,
  base: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  const baseAncestors = new Set<string>([base.id]);
  let curBaseParent = base.parentId ? nodeById.get(base.parentId) : undefined;
  while (curBaseParent && !baseAncestors.has(curBaseParent.id)) {
    baseAncestors.add(curBaseParent.id);
    curBaseParent = curBaseParent.parentId ? nodeById.get(curBaseParent.parentId) : undefined;
  }

  const chain: DesignNode[] = [];
  const visited = new Set<string>([node.id]);
  let curNodeParent = node.parentId ? nodeById.get(node.parentId) : undefined;
  while (curNodeParent && !visited.has(curNodeParent.id)) {
    visited.add(curNodeParent.id);
    if (
      (curNodeParent.type === 'group' || curNodeParent.type === 'frame')
      && !baseAncestors.has(curNodeParent.id)
    ) {
      chain.push(curNodeParent);
    }
    curNodeParent = curNodeParent.parentId ? nodeById.get(curNodeParent.parentId) : undefined;
  }
  chain.reverse();
  return chain;
}

/**
 * Collects all emitted IDs of mask bases (and their container ancestors) that control
 * whether `node` is effectively visible. Used by Live Preview `syncMaskBaseVisibility`
 * to reveal or hide clipped layers when a mask base's visibility toggles dynamically.
 */
export function collectClipMaskBaseHierarchyIds(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  idPrefix = '',
): string[] {
  const chain = resolveNodeClipMaskChain(node, nodeById);
  if (chain.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of chain) {
    let cur: DesignNode | undefined = entry.base;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.push(idPrefix ? `${idPrefix}${cur.id}` : cur.id);
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
    }
  }
  return out;
}

export function isAnyClipMaskBaseVisibilityDynamic(
  chain: readonly ClipMaskChainEntry[],
  nodeById: ReadonlyMap<string, DesignNode>,
  idPrefix = '',
  dynamicVisibilityTargets?: DynamicVisibilityTargets,
): boolean {
  if (!dynamicVisibilityTargets || chain.length === 0) return false;
  if (dynamicVisibilityTargets.hasWildcard) return true;
  if (dynamicVisibilityTargets.ids.size === 0) return false;
  for (const entry of chain) {
    let cur: DesignNode | undefined = entry.base;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const emitted = idPrefix ? `${idPrefix}${cur.id}` : cur.id;
      if (dynamicVisibilityTargets.ids.has(emitted) || dynamicVisibilityTargets.ids.has(cur.id)) {
        return true;
      }
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
    }
  }
  return false;
}

export interface ClipMaskChainEntry {
  readonly base: DesignNode;
  readonly mode: 'inside' | 'outside';
}

export function resolveNodeClipMaskChain(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): ClipMaskChainEntry[] {
  const chain: ClipMaskChainEntry[] = [];
  const visited = new Set<string>([node.id]);
  let cur: DesignNode = node;
  while (cur.clipMaskBaseId && !visited.has(cur.clipMaskBaseId)) {
    const base = nodeById.get(cur.clipMaskBaseId);
    if (!base) break;
    visited.add(base.id);
    chain.push({
      base,
      mode: cur.clipMaskMode === 'outside' ? 'outside' : 'inside',
    });
    cur = base;
  }
  return chain;
}

export function isAnyClipMaskBaseHidden(
  chain: readonly ClipMaskChainEntry[],
  allNodes?: readonly DesignNode[],
  nodeById?: ReadonlyMap<string, DesignNode>,
  effectiveStates?: ReadonlyMap<string, { visible: boolean; locked: boolean }>,
): boolean {
  if (chain.length === 0) return false;
  if (effectiveStates) {
    return chain.some((entry) => !effectiveStates.get(entry.base.id)?.visible);
  }
  if (allNodes) {
    const states = getEffectiveLayerStates(allNodes);
    return chain.some((entry) => !states.get(entry.base.id)?.visible);
  }
  return chain.some((entry) => {
    let cur: DesignNode | undefined = entry.base;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (!cur.visible) return true;
      cur = cur.parentId ? nodeById?.get(cur.parentId) : undefined;
    }
    return false;
  });
}

export function isMaskBaseDynamicallyTransformed(
  node: DesignNode,
  base: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  allNodes?: readonly DesignNode[],
  idPrefix = '',
  dynamicTargets?: DynamicTransformTargets,
): boolean {
  const matchesId = (id: string): boolean => {
    if (!dynamicTargets) return false;
    if (dynamicTargets.hasWildcard) return true;
    if (dynamicTargets.ids.size === 0) return false;
    const emitted = idPrefix ? `${idPrefix}${id}` : id;
    return dynamicTargets.ids.has(emitted) || dynamicTargets.ids.has(id);
  };

  const chain = resolveNodeClipMaskChain(node, nodeById);
  const basesToCheck = chain.length > 0 ? chain.map((entry) => entry.base) : [base];

  for (const candidateBase of basesToCheck) {
    if (hasPseudoStateTransform(candidateBase) || matchesId(candidateBase.id)) return true;

    for (const anc of getNonSharedContainerAncestors(node, candidateBase, nodeById)) {
      if (hasPseudoStateTransform(anc) || matchesId(anc.id)) return true;
    }

    for (const nodeAnc of getNonSharedNodeAncestors(node, candidateBase, nodeById)) {
      if (hasPseudoStateTransform(nodeAnc) || matchesId(nodeAnc.id)) return true;
    }

    if (candidateBase.type === 'group' && allNodes) {
      const queue: string[] = [candidateBase.id];
      const seen = new Set<string>([candidateBase.id]);
      while (queue.length > 0) {
        const parentId = queue.shift()!;
        for (const candidate of allNodes) {
          if (candidate.parentId !== parentId || seen.has(candidate.id) || candidate.onCanvas === false) continue;
          seen.add(candidate.id);
          if (hasPseudoStateTransform(candidate) || matchesId(candidate.id)) return true;
          if (candidate.type === 'group') {
            queue.push(candidate.id);
          }
        }
      }
    }
  }

  return false;
}

export function needsSvgMaskForClip(
  node: DesignNode,
  base: DesignNode,
  options?: { readonly isDynamicTransform?: boolean; readonly usesClipHost?: boolean; readonly chainLength?: number },
): boolean {
  if (options?.usesClipHost) return true;
  if ((options?.chainLength ?? 1) > 1) return true;
  if (node.clipMaskMode === 'outside') return true;
  if (base.type === 'path' || base.type === 'group' || base.type === 'component-instance') return true;
  if (node.type === 'text' || node.type === 'group') return true;
  if (
    node.layoutChild?.widthMode === 'hug'
    || node.layoutChild?.widthMode === 'fill'
    || node.layoutChild?.widthMode === 'relative'
    || node.layoutChild?.heightMode === 'hug'
    || node.layoutChild?.heightMode === 'fill'
    || node.layoutChild?.heightMode === 'relative'
  ) {
    return true;
  }
  if (hasPersistentVisualTransform(base) || hasPersistentVisualTransform(node)) return true;
  if (Math.abs(base.rotation) > 0.01) return true;
  if (Math.abs(node.rotation) > 0.01) return true;
  if (options?.isDynamicTransform) return true;
  return false;
}

export function buildVectorMaskId(prefix: string, nodeId: string, mode: 'inside' | 'outside'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_') || 'page';
  const safeId = nodeId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `folio-mask-${safePrefix}-${mode}-${safeId}`;
}

export interface VectorMaskDefsOptions {
  readonly idPrefix?: string;
  readonly isInstanceChild?: boolean;
  readonly dynamicTransformTargets?: DynamicTransformTargets;
  readonly dynamicVisibilityTargets?: DynamicVisibilityTargets;
  readonly componentsById?: ReadonlyMap<string, ComponentDefinition>;
  readonly tokens?: DesignTokenCollection;
  readonly jsxTransformExpr?: (params: {
    readonly localNodeId: string;
    readonly emittedNodeId: string;
    readonly cx: number;
    readonly cy: number;
    readonly width: number;
    readonly height: number;
    readonly staticTransform: string;
  }) => string | undefined;
  readonly jsxMaskBaseIdExpr?: (localNodeId: string) => string;
  readonly jsxMaskIdExpr?: (baseMaskId: string, nodeId: string, mode: 'inside' | 'outside') => string;
}

export function collectSvgMaskIdsByNodeId(
  nodes: readonly DesignNode[],
  prefix: string,
  options: {
    readonly idPrefix?: string;
    readonly dynamicTransformTargets?: DynamicTransformTargets;
    readonly dynamicVisibilityTargets?: DynamicVisibilityTargets;
  } = {},
): Map<string, string> {
  const { idPrefix = '', dynamicTransformTargets, dynamicVisibilityTargets } = options;
  const nodeById = new Map<string, DesignNode>();
  for (const item of nodes) {
    nodeById.set(item.id, item);
  }
  const effectiveStates = getEffectiveLayerStates(nodes);
  const result = new Map<string, string>();
  for (const node of nodes) {
    if (!node.clipMaskBaseId || node.onCanvas === false) continue;
    const chain = resolveNodeClipMaskChain(node, nodeById);
    if (chain.length === 0) continue;
    const isHidden = isAnyClipMaskBaseHidden(chain, nodes, nodeById, effectiveStates);
    const isVisDynamic = isAnyClipMaskBaseVisibilityDynamic(chain, nodeById, idPrefix, dynamicVisibilityTargets);
    if (isHidden && !isVisDynamic) continue;
    const base = chain[0].base;
    const isDynamicTransform = isMaskBaseDynamicallyTransformed(
      node,
      base,
      nodeById,
      nodes,
      idPrefix,
      dynamicTransformTargets,
    );
    const usesClipHost = needsClipHostWrapper(node, nodeById, {
      idPrefix,
      dynamicTransformTargets,
      dynamicVisibilityTargets,
      allNodes: nodes,
    });
    if (!needsSvgMaskForClip(node, base, { isDynamicTransform: isDynamicTransform || isVisDynamic, usesClipHost, chainLength: chain.length })) continue;
    const mode: 'inside' | 'outside' = node.clipMaskMode === 'outside' ? 'outside' : 'inside';
    result.set(node.id, buildVectorMaskId(prefix, node.id, mode));
  }
  return result;
}

export function buildVectorMaskDefsLines(
  nodes: readonly DesignNode[],
  prefix: string,
  jsxMode: boolean,
  indent: string,
  options: VectorMaskDefsOptions = {},
): string[] {
  const {
    idPrefix = '',
    isInstanceChild = false,
    dynamicTransformTargets,
    dynamicVisibilityTargets,
    componentsById,
    tokens,
    jsxTransformExpr,
    jsxMaskBaseIdExpr,
    jsxMaskIdExpr,
  } = options;
  const nodeById = new Map<string, DesignNode>();
  const childrenByParent = new Map<string, DesignNode[]>();
  for (const item of nodes) {
    nodeById.set(item.id, item);
    if (item.parentId && item.onCanvas !== false) {
      const list = childrenByParent.get(item.parentId) ?? [];
      list.push(item);
      childrenByParent.set(item.parentId, list);
    }
  }
  const effectiveStates = getEffectiveLayerStates(nodes);

  const wrapMaskTransformGroup = (
    targetNode: DesignNode,
    anchor: { readonly x: number; readonly y: number },
    innerMarkup: string,
    includeStaticRotation: boolean,
    targetIdPrefix = idPrefix,
    allowJsxTransformExpr = true,
  ): string => {
    const emittedTargetId = targetIdPrefix ? `${targetIdPrefix}${targetNode.id}` : targetNode.id;
    const dx = roundCss(targetNode.x - anchor.x);
    const dy = roundCss(targetNode.y - anchor.y);
    const w = roundCss(Math.max(1, targetNode.width));
    const h = roundCss(Math.max(1, targetNode.height));
    const localOrigin = targetNode.customPivot
      ? { x: targetNode.width * targetNode.customPivot.x, y: targetNode.height * targetNode.customPivot.y }
      : resolveOriginPointLocal(
          targetNode.width,
          targetNode.height,
          targetNode.transformOrigin ?? 'center',
        );
    const cx = roundCss(dx + localOrigin.x);
    const cy = roundCss(dy + localOrigin.y);
    let staticTransform = '';
    if (hasPersistentVisualTransform(targetNode)) {
      const m = composeTransformAroundPivot({
        pivotX: cx,
        pivotY: cy,
        translateX: targetNode.visualOffset?.x ?? 0,
        translateY: targetNode.visualOffset?.y ?? 0,
        rotationDeg: includeStaticRotation && targetNode.type !== 'group' ? (targetNode.rotation || 0) : 0,
        scaleX: targetNode.scaleX ?? 1,
        scaleY: targetNode.scaleY ?? 1,
      });
      staticTransform = matrixToSvgAttribute(m) ?? '';
    } else if (includeStaticRotation && targetNode.type !== 'group' && Math.abs(targetNode.rotation) > 0.01) {
      staticTransform = `rotate(${roundCss(targetNode.rotation)} ${cx} ${cy})`;
    }

    const attrs: string[] = [];
    if (jsxMode && jsxMaskBaseIdExpr && allowJsxTransformExpr) {
      attrs.push(`data-folio-mask-base={${jsxMaskBaseIdExpr(targetNode.id)}}`);
    } else {
      attrs.push(`data-folio-mask-base="${escapeAttr(emittedTargetId)}"`);
    }
    attrs.push(
      `data-folio-mask-cx="${cx}"`,
      `data-folio-mask-cy="${cy}"`,
      `data-folio-mask-w="${w}"`,
      `data-folio-mask-h="${h}"`,
    );
    if (staticTransform) {
      attrs.push(`data-folio-mask-static-transform="${escapeAttr(staticTransform)}"`);
    }

    if (jsxMode && jsxTransformExpr && allowJsxTransformExpr) {
      const dynExpr = jsxTransformExpr({
        localNodeId: targetNode.id,
        emittedNodeId: emittedTargetId,
        cx,
        cy,
        width: w,
        height: h,
        staticTransform,
      });
      if (dynExpr) {
        attrs.push(`transform={${dynExpr}}`);
      } else if (staticTransform) {
        attrs.push(`transform="${escapeAttr(staticTransform)}"`);
      }
    } else if (staticTransform) {
      attrs.push(`transform="${escapeAttr(staticTransform)}"`);
    }

    if (!targetNode.visible) {
      attrs.push(jsxMode ? 'style={{ display: "none" }}' : 'style="display:none"');
    }

    return `<g ${attrs.join(' ')}>${innerMarkup}</g>`;
  };

  const wrapInverseAncestorGroup = (
    ancestorNode: DesignNode,
    anchor: { readonly x: number; readonly y: number },
    innerMarkup: string,
  ): string => {
    const emittedAncId = idPrefix ? `${idPrefix}${ancestorNode.id}` : ancestorNode.id;
    const dx = roundCss(ancestorNode.x - anchor.x);
    const dy = roundCss(ancestorNode.y - anchor.y);
    const w = roundCss(Math.max(1, ancestorNode.width));
    const h = roundCss(Math.max(1, ancestorNode.height));
    const cx = roundCss(dx + ancestorNode.width / 2);
    const cy = roundCss(dy + ancestorNode.height / 2);
    const attrs: string[] = [
      jsxMode && jsxMaskBaseIdExpr
        ? `data-folio-mask-inverse-ancestor={${jsxMaskBaseIdExpr(ancestorNode.id)}}`
        : `data-folio-mask-inverse-ancestor="${escapeAttr(emittedAncId)}"`,
      `data-folio-mask-cx="${cx}"`,
      `data-folio-mask-cy="${cy}"`,
      `data-folio-mask-w="${w}"`,
      `data-folio-mask-h="${h}"`,
    ];
    return `<g ${attrs.join(' ')}>${innerMarkup}</g>`;
  };

  const renderMaskTargetShape = (
    targetNode: DesignNode,
    anchor: { readonly x: number; readonly y: number },
    baseFill: string,
    visited: Set<string>,
    activeChildrenByParent: ReadonlyMap<string, DesignNode[]> = childrenByParent,
    targetIdPrefix = idPrefix,
    allowJsxTransformExpr = true,
    visitedComponentIds: ReadonlySet<string> = new Set<string>(),
    componentDepth = 0,
  ): string => {
    if (visited.has(targetNode.id)) return '';
    visited.add(targetNode.id);

    const dx = roundCss(targetNode.x - anchor.x);
    const dy = roundCss(targetNode.y - anchor.y);
    const w = roundCss(Math.max(1, targetNode.width));
    const h = roundCss(Math.max(1, targetNode.height));
    const cx = roundCss(dx + targetNode.width / 2);
    const cy = roundCss(dy + targetNode.height / 2);

    if (targetNode.type === 'group') {
      const directChildren = (activeChildrenByParent.get(targetNode.id) ?? []).filter((child) => child.visible);
      const renderedChildren = directChildren
        .map((child) =>
          renderMaskTargetShape(
            child,
            anchor,
            baseFill,
            visited,
            activeChildrenByParent,
            targetIdPrefix,
            allowJsxTransformExpr,
            visitedComponentIds,
            componentDepth,
          ),
        )
        .filter(Boolean);
      if (renderedChildren.length > 0) {
        return wrapMaskTransformGroup(targetNode, anchor, renderedChildren.join(''), false, targetIdPrefix, allowJsxTransformExpr);
      }
      const fallbackRect = `<rect x="${dx}" y="${dy}" width="${w}" height="${h}" fill="${baseFill}" />`;
      return wrapMaskTransformGroup(targetNode, anchor, fallbackRect, false, targetIdPrefix, allowJsxTransformExpr);
    }

    if (
      targetNode.type === 'component-instance'
      && componentsById
      && !visitedComponentIds.has(targetNode.componentId)
      && componentDepth < MAX_COMPONENT_RENDER_DEPTH
    ) {
      const master = componentsById.get(targetNode.componentId);
      if (master) {
        const nextVisitedComponents = new Set(visitedComponentIds);
        nextVisitedComponents.add(master.id);
        const resolvedRaw = resolveComponentInstanceNodes(targetNode, master, tokens);
        const resolvedChildren = resolvedRaw.some((child) => child.layout && child.layout.mode !== 'none')
          ? applyAutoLayoutToNodes(resolvedRaw, undefined, tokens)
          : resolvedRaw;
        const onCanvasChildren = resolvedChildren.filter((child) => child.onCanvas !== false);
        const childStates = getEffectiveLayerStates(onCanvasChildren);
        const childChildrenByParent = new Map<string, DesignNode[]>();
        const childRoots: DesignNode[] = [];
        const childById = new Map(onCanvasChildren.map((child) => [child.id, child]));
        for (const child of onCanvasChildren) {
          if (child.parentId && childById.has(child.parentId)) {
            const list = childChildrenByParent.get(child.parentId) ?? [];
            list.push(child);
            childChildrenByParent.set(child.parentId, list);
          } else {
            childRoots.push(child);
          }
        }
        const scaleX = roundCss(targetNode.width / Math.max(1, master.document.width));
        const scaleY = roundCss(targetNode.height / Math.max(1, master.document.height));
        const nestedPrefix = `${targetIdPrefix ? `${targetIdPrefix}${targetNode.id}` : targetNode.id}__`;
        const childVisited = new Set<string>();
        const renderedInstChildren = childRoots
          .filter((child) => childStates.get(child.id)?.visible)
          .map((child) =>
            renderMaskTargetShape(
              child,
              { x: 0, y: 0 },
              baseFill,
              childVisited,
              childChildrenByParent,
              nestedPrefix,
              false,
              nextVisitedComponents,
              componentDepth + 1,
            ),
          )
          .filter(Boolean);
        if (renderedInstChildren.length > 0) {
          const innerTransform =
            Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001
              ? `translate(${dx} ${dy}) scale(${scaleX} ${scaleY})`
              : `translate(${dx} ${dy})`;
          const innerGroup = `<g transform="${escapeAttr(innerTransform)}">${renderedInstChildren.join('')}</g>`;
          return wrapMaskTransformGroup(targetNode, anchor, innerGroup, true, targetIdPrefix, allowJsxTransformExpr);
        }
      }
    }

    let primitiveEl = '';
    if (targetNode.type === 'ellipse') {
      const rx = roundCss(Math.max(0.5, targetNode.width / 2));
      const ry = roundCss(Math.max(0.5, targetNode.height / 2));
      primitiveEl = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${baseFill}" />`;
    } else if (targetNode.type === 'path') {
      const d = serializePathPointsToSvgD(targetNode.points, targetNode.closed, targetNode.subpaths);
      const fillRuleAttr =
        targetNode.style.fillRule === 'evenodd'
          ? jsxMode
            ? ' fillRule="evenodd"'
            : ' fill-rule="evenodd"'
          : '';
      primitiveEl = `<path d="${escapeAttr(d)}" transform="${escapeAttr(`translate(${dx} ${dy})`)}" fill="${baseFill}"${fillRuleAttr} />`;
    } else if (
      (targetNode.type === 'rect' || targetNode.type === 'frame' || targetNode.type === 'image')
      && targetNode.style.cornerRadii
    ) {
      const d = buildRoundedRectSvgPath(dx, dy, w, h, targetNode.style.cornerRadii);
      primitiveEl = `<path d="${escapeAttr(d)}" fill="${baseFill}" />`;
    } else {
      const radius =
        (targetNode.type === 'rect' || targetNode.type === 'frame' || targetNode.type === 'image') && targetNode.style.radius
          ? roundCss(Math.max(0, targetNode.style.radius))
          : 0;
      const rxAttr = radius > 0 ? ` rx="${radius}"` : '';
      primitiveEl = `<rect x="${dx}" y="${dy}" width="${w}" height="${h}"${rxAttr} fill="${baseFill}" />`;
    }

    return wrapMaskTransformGroup(targetNode, anchor, primitiveEl, true, targetIdPrefix, allowJsxTransformExpr);
  };

  const maskBlocks: string[] = [];
  for (const node of nodes) {
    if (!node.clipMaskBaseId || node.onCanvas === false) continue;
    const chain = resolveNodeClipMaskChain(node, nodeById);
    if (chain.length === 0) continue;
    const isHidden = isAnyClipMaskBaseHidden(chain, nodes, nodeById, effectiveStates);
    const isVisDynamic = isAnyClipMaskBaseVisibilityDynamic(chain, nodeById, idPrefix, dynamicVisibilityTargets);
    if (isHidden && !isVisDynamic) continue;
    const base = chain[0].base;
    const isDynamicTransform = isMaskBaseDynamicallyTransformed(
      node,
      base,
      nodeById,
      nodes,
      idPrefix,
      dynamicTransformTargets,
    );
    const usesClipHost = needsClipHostWrapper(node, nodeById, {
      idPrefix,
      dynamicTransformTargets,
      dynamicVisibilityTargets,
      allNodes: nodes,
    });
    if (!needsSvgMaskForClip(node, base, { isDynamicTransform: isDynamicTransform || isVisDynamic, usesClipHost, chainLength: chain.length })) continue;

    const mode: 'inside' | 'outside' = chain[0].mode;
    const maskId = buildVectorMaskId(prefix, node.id, mode);

    const maskAnchor = usesClipHost
      ? resolveClipHostAnchor(node, nodeById, isInstanceChild)
      : { x: node.x, y: node.y };

    const wrapForTargetRotation = (rawShapeEl: string): string => {
      if (usesClipHost) {
        const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
        if (parent && (hasPersistentVisualTransform(parent) || (parent.type !== 'group' && Math.abs(parent.rotation) > 0.01))) {
          const borderInset = getNodeBorderInset(parent);
          const parentOrigin = parent.customPivot
            ? { x: parent.width * parent.customPivot.x, y: parent.height * parent.customPivot.y }
            : resolveOriginPointLocal(
                parent.width,
                parent.height,
                parent.transformOrigin ?? 'center',
              );
          const pcxLocal = roundCss(parentOrigin.x - borderInset.left);
          const pcyLocal = roundCss(parentOrigin.y - borderInset.top);
          if (hasPersistentVisualTransform(parent)) {
            const pm = composeTransformAroundPivot({
              pivotX: pcxLocal,
              pivotY: pcyLocal,
              translateX: parent.visualOffset?.x ?? 0,
              translateY: parent.visualOffset?.y ?? 0,
              rotationDeg: parent.type === 'group' ? 0 : (parent.rotation || 0),
              scaleX: parent.scaleX ?? 1,
              scaleY: parent.scaleY ?? 1,
            });
            const invPm = invertMatrix(pm);
            const invAttr = invPm ? matrixToSvgAttribute(invPm) : undefined;
            if (invAttr) {
              return `<g transform="${escapeAttr(invAttr)}">${rawShapeEl}</g>`;
            }
          } else {
            return `<g transform="${escapeAttr(`rotate(${roundCss(-parent.rotation)} ${pcxLocal} ${pcyLocal})`)}">${rawShapeEl}</g>`;
          }
        }
        return rawShapeEl;
      }
      const nodeRot = node.type === 'group' ? 0 : (node.rotation || 0);
      const nodeOrigin = node.customPivot
        ? { x: node.width * node.customPivot.x, y: node.height * node.customPivot.y }
        : resolveOriginPointLocal(
            node.width,
            node.height,
            node.transformOrigin ?? 'center',
          );
      if (hasPersistentVisualTransform(node)) {
        const nm = composeTransformAroundPivot({
          pivotX: nodeOrigin.x,
          pivotY: nodeOrigin.y,
          translateX: node.visualOffset?.x ?? 0,
          translateY: node.visualOffset?.y ?? 0,
          rotationDeg: nodeRot,
          scaleX: node.scaleX ?? 1,
          scaleY: node.scaleY ?? 1,
        });
        const invNm = invertMatrix(nm);
        const invAttr = invNm ? matrixToSvgAttribute(invNm) : undefined;
        if (invAttr) {
          return `<g transform="${escapeAttr(invAttr)}">${rawShapeEl}</g>`;
        }
      } else if (Math.abs(nodeRot) > 0.01) {
        return `<g transform="${escapeAttr(`rotate(${roundCss(-nodeRot)} ${roundCss(nodeOrigin.x)} ${roundCss(nodeOrigin.y)})`)}">${rawShapeEl}</g>`;
      }
      return rawShapeEl;
    };

    // Emit masks from outermost ancestor base down to direct base so chained masks
    // (`C -> B -> A`) intersect cleanly in the exact same `userSpaceOnUse` space.
    for (let chainIdx = chain.length - 1; chainIdx >= 0; chainIdx -= 1) {
      const entry = chain[chainIdx];
      const entryBaseFill = entry.mode === 'outside' ? '#000000' : '#ffffff';
      const entryBgFill = entry.mode === 'outside' ? '#ffffff' : '#000000';

      let shapeEl = renderMaskTargetShape(entry.base, maskAnchor, entryBaseFill, new Set<string>());
      const nonSharedAncestors = getNonSharedContainerAncestors(node, entry.base, nodeById);
      for (let i = nonSharedAncestors.length - 1; i >= 0; i -= 1) {
        shapeEl = wrapMaskTransformGroup(nonSharedAncestors[i], maskAnchor, shapeEl, false);
      }
      let wrappedShapeEl = wrapForTargetRotation(shapeEl);
      const nonSharedNodeAncestors = getNonSharedNodeAncestors(node, entry.base, nodeById);
      // Apply outer-to-inner so innermost non-shared ancestor is the outermost SVG `<g>`:
      // T_inner^-1( T_outer^-1( MaskShape ) ) matches DOM `T_outer( T_inner( p_local ) )`.
      for (let i = 0; i < nonSharedNodeAncestors.length; i += 1) {
        wrappedShapeEl = wrapInverseAncestorGroup(nonSharedNodeAncestors[i], maskAnchor, wrappedShapeEl);
      }

      const isFinalMask = chainIdx === 0;
      const currentStaticMaskId = isFinalMask ? maskId : `${maskId}__chain-${chainIdx}`;
      const parentChainStaticMaskId = chainIdx < chain.length - 1 ? `${maskId}__chain-${chainIdx + 1}` : null;

      const maskIdAttr =
        jsxMode && jsxMaskIdExpr
          ? isFinalMask
            ? `id={${jsxMaskIdExpr(maskId, node.id, mode)}}`
            : `id={\`\${${jsxMaskIdExpr(maskId, node.id, mode)}}__chain-${chainIdx}\`}`
          : `id="${escapeAttr(currentStaticMaskId)}"`;

      if (parentChainStaticMaskId) {
        const parentMaskAttr =
          jsxMode && jsxMaskIdExpr
            ? `mask={\`url(#\${${jsxMaskIdExpr(maskId, node.id, mode)}}__chain-${chainIdx + 1})\`}`
            : `mask="url(#${escapeAttr(parentChainStaticMaskId)})"`;
        maskBlocks.push(
          `${indent}    <mask ${maskIdAttr} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000">`,
          `${indent}      <g ${parentMaskAttr}>`,
          `${indent}        <rect x="-10000" y="-10000" width="20000" height="20000" fill="${entryBgFill}" />`,
          `${indent}        ${wrappedShapeEl}`,
          `${indent}      </g>`,
          `${indent}    </mask>`,
        );
      } else {
        maskBlocks.push(
          `${indent}    <mask ${maskIdAttr} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000">`,
          `${indent}      <rect x="-10000" y="-10000" width="20000" height="20000" fill="${entryBgFill}" />`,
          `${indent}      ${wrappedShapeEl}`,
          `${indent}    </mask>`,
        );
      }
    }
  }

  if (maskBlocks.length === 0) return [];

  if (jsxMode) {
    return [
      `${indent}<svg width={0} height={0} aria-hidden="true" style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}>`,
      `${indent}  <defs>`,
      ...maskBlocks,
      `${indent}  </defs>`,
      `${indent}</svg>`,
    ];
  }

  return [
    `${indent}<svg width="0" height="0" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none">`,
    `${indent}  <defs>`,
    ...maskBlocks,
    `${indent}  </defs>`,
    `${indent}</svg>`,
  ];
}
