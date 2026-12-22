import { memo } from 'preact/compat';
import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { isTransparentColor } from '../../core/document/styling';
import {
  createPathPointsSvgSerializationScratch,
  serializePathPointsToSvgDCompactWithScratch,
  type PathPointsSvgSerializationScratch,
} from '../../core/document/vector';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  PathNode,
} from '../../core/document/types';
import { MaskedNodeArtwork, MemoDocumentMaskDefs, type InstanceRigPoseMap } from './artwork';
import { buildSmoothSvgTrailPath } from './canvasHelpers';
import { hasPersistentTransformInChain, hasPersistentVisualTransform } from '../../core/transform';
import { getAncestorGroupSvgTransformEntries, type AncestorGroupSvgTransformEntry } from './transformUtils';
import type { PrototypeNodeOverride } from '../prototype/runtime';

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_NODES: DesignNode[] = [];
const EMPTY_COMPONENTS: ComponentDefinition[] = [];
const EMPTY_COMPONENT_MAP: ReadonlyMap<string, ComponentDefinition> = new Map();

function findOverlayRootId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | null {
  const visited = new Set<string>();
  let current: DesignNode | undefined = node;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.overlay === true) return current.id;
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return null;
}

function getOverlaySafeFrameClipIds(
  node: DesignNode,
  overlayRootId: string,
  nodeById: ReadonlyMap<string, DesignNode>,
  frameClipIds: readonly string[],
): readonly string[] {
  if (node.id === overlayRootId) return EMPTY_STRING_ARRAY;
  const allowedAncestors = new Set<string>([overlayRootId]);
  const visited = new Set<string>([node.id]);
  let current = node.parentId ? nodeById.get(node.parentId) : undefined;
  let reachedOverlayRoot = false;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    allowedAncestors.add(current.id);
    if (current.id === overlayRootId) {
      reachedOverlayRoot = true;
      break;
    }
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  if (!reachedOverlayRoot) return EMPTY_STRING_ARRAY;
  const clipped = frameClipIds.filter((id) => allowedAncestors.has(id));
  return clipped.length > 0 ? clipped : EMPTY_STRING_ARRAY;
}

function reuseStableNodeIdList(
  previous: readonly string[] | undefined,
  next: readonly string[],
): readonly string[] {
  if (previous && previous.length === next.length) {
    let unchanged = true;
    for (let index = 0; index < next.length; index += 1) {
      if (previous[index] !== next[index]) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return previous;
  }
  return next.length === 0 ? EMPTY_STRING_ARRAY : next;
}


interface CanvasPathGeometryCacheEntry {
  readonly points: PathNode['points'];
  readonly subpaths: PathNode['subpaths'];
  readonly closed: PathNode['closed'];
  readonly domVersion: number;
  readonly mainPaths: readonly SVGPathElement[];
  readonly hitPaths: readonly SVGPathElement[];
  readonly serializationScratch: PathPointsSvgSerializationScratch;
}

const canvasPathGeometryCache = new WeakMap<SVGGElement, CanvasPathGeometryCacheEntry>();

function areCachedSvgPathTargetsAttached(
  wrapper: SVGGElement,
  targets: readonly SVGPathElement[],
): boolean {
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    if (!target.isConnected || !wrapper.contains(target)) return false;
  }
  return true;
}

/**
 * Simple Path geometry can change every animation frame while its SVG styling,
 * transforms and ownership remain stable. Those nodes are safe to update through
 * their existing SVG path element instead of rebuilding the complete VDOM subtree.
 * Trim, arrows, media fills and non-centred strokes retain the normal render path.
 */
function supportsCanvasPathGeometryOnlyUpdate(node: DesignNode): node is PathNode {
  if (node.type !== 'path') return false;
  const style = node.style;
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

function arePathNodesEqualExceptGeometry(previous: DesignNode, next: DesignNode): boolean {
  if (!supportsCanvasPathGeometryOnlyUpdate(previous) || !supportsCanvasPathGeometryOnlyUpdate(next)) {
    return false;
  }
  const previousRecord = previous as unknown as Record<string, unknown>;
  const nextRecord = next as unknown as Record<string, unknown>;
  const previousKeys = Object.keys(previousRecord);
  const nextKeys = Object.keys(nextRecord);
  if (previousKeys.length !== nextKeys.length) return false;
  for (const key of previousKeys) {
    if (key === 'points' || key === 'subpaths') continue;
    if (!Object.prototype.hasOwnProperty.call(nextRecord, key) || previousRecord[key] !== nextRecord[key]) {
      return false;
    }
  }
  return true;
}

function areMemoCanvasLayerItemPropsEqual(
  previous: MemoCanvasLayerItemProps,
  next: MemoCanvasLayerItemProps,
): boolean {
  const previousKeys = Object.keys(previous) as Array<keyof MemoCanvasLayerItemProps>;
  const nextKeys = Object.keys(next) as Array<keyof MemoCanvasLayerItemProps>;
  if (previousKeys.length !== nextKeys.length) return false;
  for (const key of previousKeys) {
    if (key === 'node') continue;
    if (!Object.prototype.hasOwnProperty.call(next, key) || previous[key] !== next[key]) return false;
  }
  if (previous.node === next.node) return true;
  return arePathNodesEqualExceptGeometry(previous.node, next.node);
}

interface MemoCanvasLayerItemProps {
  readonly node: DesignNode;
  readonly maskIds: readonly string[];
  readonly frameIds: readonly string[];
  readonly ancestorTransformsKey: string;
  readonly ancestorTransformEntries: readonly AncestorGroupSvgTransformEntry[];
  readonly ancestorPersistentKey: string;
  readonly nodeById?: ReadonlyMap<string, DesignNode>;
  readonly maskPrefix: string;
  readonly components: ComponentDefinition[];
  readonly componentById: ReadonlyMap<string, ComponentDefinition>;
  readonly assets?: readonly AssetReference[];
  readonly assetById?: ReadonlyMap<string, AssetReference>;
  readonly tokens?: DesignTokenCollection;
  readonly animationTimeMs?: number;
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly instanceRigPosesByPath?: InstanceRigPoseMap;
  readonly eraserMode: 'none' | 'slice' | 'object';
  readonly liveEraserMaskId?: string;
}

const MemoCanvasLayerItem = memo(function MemoCanvasLayerItem({
  node,
  maskIds,
  frameIds,
  ancestorTransformsKey: _ancestorTransformsKey,
  ancestorTransformEntries,
  ancestorPersistentKey: _ancestorPersistentKey,
  nodeById,
  maskPrefix,
  components,
  componentById,
  assets,
  assetById,
  tokens,
  animationTimeMs,
  nodeOverrides,
  instanceRigPosesByPath,
  eraserMode,
  liveEraserMaskId,
}: MemoCanvasLayerItemProps) {
  const artwork = (
    <MaskedNodeArtwork
      node={node}
      nodes={EMPTY_NODES}
      components={components}
      assets={assets}
      maskPrefix={maskPrefix}
      resolvedMaskIds={maskIds}
      resolvedFrameIds={frameIds}
      resolvedAncestorTransformEntries={ancestorTransformEntries}
      nodeById={nodeById}
      componentById={componentById}
      assetById={assetById}
      tokens={tokens}
      animationTimeMs={animationTimeMs}
      nodeOverrides={nodeOverrides}
      instanceRigPosesByPath={instanceRigPosesByPath}
      includeOffCanvasNodes
    />
  );
  if (eraserMode === 'slice' && liveEraserMaskId) {
    return <g mask={`url(#${liveEraserMaskId})`}>{artwork}</g>;
  }
  if (eraserMode === 'object') {
    return <g opacity={0.18}>{artwork}</g>;
  }
  return artwork;
}, areMemoCanvasLayerItemPropsEqual);

export interface LiveEraserPreview {
  readonly points: ReadonlyArray<{ x: number; y: number }>;
  readonly size: number;
  readonly mode: 'slice' | 'object';
  readonly targetNodeIds: ReadonlySet<string>;
}

export interface CanvasSceneLayerProps {
  readonly width: number;
  readonly height: number;
  readonly background: string;
  readonly canvasNodes: readonly DesignNode[];
  readonly renderNodes: readonly DesignNode[];
  readonly inlineEditNodeId: string | null;
  readonly components: readonly ComponentDefinition[];
  readonly assets?: readonly AssetReference[];
  readonly maskPrefix: string;
  readonly nodeById: ReadonlyMap<string, DesignNode>;
  readonly clipMaskMap: ReadonlyMap<string, string[]>;
  readonly frameClipMap: ReadonlyMap<string, string[]>;
  readonly componentById: ReadonlyMap<string, ComponentDefinition>;
  readonly assetById?: ReadonlyMap<string, AssetReference>;
  readonly tokens?: DesignTokenCollection;
  /** Node IDs currently isolated onto the active drag overlay layer (skipped here without mutating scene arrays). */
  readonly hiddenNodeIds?: ReadonlySet<string> | null;
  /** Live real-time SVG eraser cutout mask (Slice mode) or fade-out preview (Object mode) while dragging. */
  readonly liveEraserPreview?: LiveEraserPreview | null;
  /** Monotonic revision from assetStore so async IndexedDB hydration invalidates React.memo cleanly. */
  readonly assetCacheRevision?: number;
  /** Active animation playback clock (ms) for live embedded ComponentInstance animations. */
  readonly animationTimeMs?: number;
  /** Active Node Logic runtime node overrides (e.g. transform) for real-time Canvas & clip-mask sync. */
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  /** Optional per-instance-path runtime rig bone poses for embedded Component Instances. */
  readonly instanceRigPosesByPath?: InstanceRigPoseMap;
}

/**
 * Memoized static SVG scene layer with per-layer memo isolation.
 * Editing a single layer's fill/style only re-renders that layer's SVG subtree
 * while all N-1 untouched layers bail out in O(1) memo checks.
 */
export const CanvasSceneLayer = memo(function CanvasSceneLayer({
  width,
  height,
  background,
  canvasNodes,
  renderNodes,
  inlineEditNodeId,
  components,
  assets,
  maskPrefix,
  nodeById,
  clipMaskMap,
  frameClipMap,
  componentById,
  assetById,
  tokens,
  hiddenNodeIds,
  liveEraserPreview,
  animationTimeMs,
  nodeOverrides,
  instanceRigPosesByPath,
}: CanvasSceneLayerProps) {
  const orderedRenderNodes = useMemo(() => {
    const regular: DesignNode[] = [];
    const floating: DesignNode[] = [];
    for (const node of renderNodes) {
      if (findOverlayRootId(node, nodeById)) floating.push(node);
      else regular.push(node);
    }
    return floating.length === 0 ? renderNodes : [...regular, ...floating];
  }, [renderNodes, nodeById]);
  const pathGeometryLayerRef = useRef<SVGGElement | null>(null);
  const pathGeometryWrappersByNodeId = useRef(new Map<string, SVGGElement>());
  const pathGeometryDomVersion = useRef(0);
  const stableClipIdsByNodeId = useRef(new Map<string, {
    readonly maskIds: readonly string[];
    readonly frameIds: readonly string[];
  }>());

  useLayoutEffect(() => {
    const layer = pathGeometryLayerRef.current;
    if (!layer || typeof MutationObserver === 'undefined') return;

    const observer = new MutationObserver((records) => {
      for (let index = 0; index < records.length; index += 1) {
        if (records[index].type === 'childList') {
          pathGeometryDomVersion.current += 1;
          break;
        }
      }
    });
    observer.observe(layer, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const layer = pathGeometryLayerRef.current;
    if (!layer) return;

    // Keep the ancestry cache bounded during long editing sessions with heavy
    // layer creation/deletion or viewport culling. Retained entries are useful
    // only while their node remains in the current render set.
    const clipIdCache = stableClipIdsByNodeId.current;
    if (clipIdCache.size > renderNodes.length + 128) {
      const activeNodeIds = new Set<string>();
      for (const node of renderNodes) activeNodeIds.add(node.id);
      for (const nodeId of clipIdCache.keys()) {
        if (!activeNodeIds.has(nodeId)) clipIdCache.delete(nodeId);
      }
    }

    const wrappersByNodeId = pathGeometryWrappersByNodeId.current;
    if (wrappersByNodeId.size > renderNodes.length + 128) {
      const activeNodeIds = new Set<string>();
      for (const node of renderNodes) {
        if (supportsCanvasPathGeometryOnlyUpdate(node)) activeNodeIds.add(node.id);
      }
      for (const nodeId of wrappersByNodeId.keys()) {
        if (!activeNodeIds.has(nodeId)) wrappersByNodeId.delete(nodeId);
      }
    }

    let refreshWrappers = false;
    for (const node of renderNodes) {
      if (!supportsCanvasPathGeometryOnlyUpdate(node)) continue;
      const wrapper = wrappersByNodeId.get(node.id);
      if (!wrapper || !wrapper.isConnected || !layer.contains(wrapper)) {
        refreshWrappers = true;
        break;
      }
    }
    if (refreshWrappers) {
      wrappersByNodeId.clear();
      const wrappers = layer.querySelectorAll<SVGGElement>('[data-node-id]');
      for (let index = 0; index < wrappers.length; index += 1) {
        const nodeId = wrappers[index].getAttribute('data-node-id');
        if (nodeId) wrappersByNodeId.set(nodeId, wrappers[index]);
      }
    }

    const domVersion = pathGeometryDomVersion.current;
    for (const node of renderNodes) {
      if (!supportsCanvasPathGeometryOnlyUpdate(node)) continue;
      const wrapper = wrappersByNodeId.get(node.id);
      if (!wrapper) continue;
      const cached = canvasPathGeometryCache.get(wrapper);
      const geometryUnchanged =
        cached?.points === node.points &&
        cached.subpaths === node.subpaths &&
        cached.closed === node.closed;
      const cachedTargetsValid = Boolean(
        cached &&
        cached.domVersion === domVersion &&
        areCachedSvgPathTargetsAttached(wrapper, cached.mainPaths) &&
        areCachedSvgPathTargetsAttached(wrapper, cached.hitPaths),
      );
      if (geometryUnchanged && cachedTargetsValid) continue;

      const serializationScratch = cached?.serializationScratch ?? createPathPointsSvgSerializationScratch();
      const pathD = serializePathPointsToSvgDCompactWithScratch(
        node.points,
        node.closed,
        node.subpaths,
        serializationScratch,
      );
      const mainPaths = cachedTargetsValid
        ? cached!.mainPaths
        : Array.from(wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-main-geometry="true"]'));
      const hitPaths = cachedTargetsValid
        ? cached!.hitPaths
        : Array.from(wrapper.querySelectorAll<SVGPathElement>('[data-folio-path-hit-geometry="true"]'));
      for (let pathIndex = 0; pathIndex < mainPaths.length; pathIndex += 1) {
        mainPaths[pathIndex].setAttribute('d', pathD);
      }
      for (let pathIndex = 0; pathIndex < hitPaths.length; pathIndex += 1) {
        hitPaths[pathIndex].setAttribute('d', pathD);
      }
      canvasPathGeometryCache.set(wrapper, {
        points: node.points,
        subpaths: node.subpaths,
        closed: node.closed,
        domVersion,
        mainPaths,
        hitPaths,
        serializationScratch,
      });
    }
  }, [renderNodes]);

  const checkerboardId = `${maskPrefix}--checkerboard`;
  const isTransparentBg = isTransparentColor(background);
  const liveEraserMaskId = `${maskPrefix}--live-eraser-mask`;
  const hasLiveSliceMask = Boolean(
    liveEraserPreview &&
      liveEraserPreview.mode === 'slice' &&
      liveEraserPreview.points.length > 0 &&
      liveEraserPreview.targetNodeIds.size > 0,
  );
  const liveEraserTrailD = hasLiveSliceMask && liveEraserPreview
    ? buildSmoothSvgTrailPath(liveEraserPreview.points)
    : '';
  const liveEraserRadius = liveEraserPreview ? Math.max(2, liveEraserPreview.size / 2) : 12;

  return (
    <>
      <defs>
        {isTransparentBg && (
          <pattern
            id={checkerboardId}
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
          >
            <rect width="24" height="24" fill="#FFFFFF" />
            <rect x="0" y="0" width="12" height="12" fill="#D9DEE8" />
            <rect x="12" y="12" width="12" height="12" fill="#D9DEE8" />
          </pattern>
        )}
        {hasLiveSliceMask && liveEraserPreview && (
          <mask
            id={liveEraserMaskId}
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width={width}
            height={height}
          >
            <rect x="0" y="0" width={width} height={height} fill="#ffffff" />
            {liveEraserPreview.points.length === 1 ? (
              <circle
                cx={liveEraserPreview.points[0].x}
                cy={liveEraserPreview.points[0].y}
                r={liveEraserRadius}
                fill="#000000"
              />
            ) : (
              <path
                d={liveEraserTrailD}
                fill="none"
                stroke="#000000"
                stroke-width={Math.max(4, liveEraserPreview.size)}
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            )}
          </mask>
        )}
        <MemoDocumentMaskDefs
          nodes={canvasNodes as DesignNode[]}
          width={width}
          height={height}
          components={components as ComponentDefinition[]}
          maskPrefix={maskPrefix}
          nodeById={nodeById as Map<string, DesignNode>}
          clipMaskMap={clipMaskMap as Map<string, string[]>}
          frameClipMap={frameClipMap as Map<string, string[]>}
          componentById={componentById as Map<string, ComponentDefinition>}
          assetById={assetById}
          tokens={tokens}
          animationTimeMs={animationTimeMs}
          nodeOverrides={nodeOverrides}
          instanceRigPosesByPath={instanceRigPosesByPath}
          includeOffCanvasNodes
        />
      </defs>
      <rect
        x="0"
        y="0"
        width={width}
        height={height}
        fill={isTransparentBg ? `url(#${checkerboardId})` : background}
        data-artboard-background={isTransparentBg ? 'transparent' : background}
      />
      <g ref={pathGeometryLayerRef}>
        {orderedRenderNodes.map((node) => {
          if (inlineEditNodeId === node.id || hiddenNodeIds?.has(node.id)) return null;
          const isEraserTarget = Boolean(liveEraserPreview?.targetNodeIds.has(node.id));
          const eraserMode: 'none' | 'slice' | 'object' =
            hasLiveSliceMask && isEraserTarget
              ? 'slice'
              : liveEraserPreview?.mode === 'object' && isEraserTarget
                ? 'object'
                : 'none';
          const previousClipIds = stableClipIdsByNodeId.current.get(node.id);
          const maskIds = reuseStableNodeIdList(
            previousClipIds?.maskIds,
            clipMaskMap.get(node.id) ?? EMPTY_STRING_ARRAY,
          );
          const frameIds = reuseStableNodeIdList(
            previousClipIds?.frameIds,
            (() => {
              const sourceFrameIds = frameClipMap.get(node.id) ?? EMPTY_STRING_ARRAY;
              const overlayRootId = findOverlayRootId(node, nodeById);
              return overlayRootId
                ? getOverlaySafeFrameClipIds(node, overlayRootId, nodeById, sourceFrameIds)
                : sourceFrameIds;
            })(),
          );
          if (
            !previousClipIds ||
            previousClipIds.maskIds !== maskIds ||
            previousClipIds.frameIds !== frameIds
          ) {
            stableClipIdsByNodeId.current.set(node.id, { maskIds, frameIds });
          }
          const ancestorTransformEntries = node.parentId
            ? getAncestorGroupSvgTransformEntries(node, nodeById, nodeOverrides, '')
            : [];
          const ancestorTransformsKey = ancestorTransformEntries.length === 0
            ? ''
            : ancestorTransformEntries.map((entry) => `${entry.id}:${entry.part}:${entry.transform}`).join('\\0');
          const hasPersistentAncestor = Boolean(
            node.parentId && hasPersistentTransformInChain(node, nodeById),
          );
          let ancestorPersistentKey = '';
          if (hasPersistentAncestor && node.parentId) {
            const parts: string[] = [];
            const seen = new Set<string>([node.id]);
            let cur = nodeById.get(node.parentId);
            while (cur && !seen.has(cur.id)) {
              seen.add(cur.id);
              if (hasPersistentVisualTransform(cur) || cur.customPivot) {
                parts.push(
                  `${cur.id}:${cur.x},${cur.y},${cur.width},${cur.height},${cur.scaleX ?? 1},${cur.scaleY ?? 1},${cur.visualOffset?.x ?? 0},${cur.visualOffset?.y ?? 0},${cur.customPivot?.x ?? ''},${cur.customPivot?.y ?? ''},${cur.rotation ?? 0}`,
                );
              }
              cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
            }
            ancestorPersistentKey = parts.join('|');
          }
          const isComponentInstance = node.type === 'component-instance';
          const needsAssets = isComponentInstance || node.type === 'image';
          const relevantOverrides =
            nodeOverrides && (isComponentInstance || nodeOverrides[node.id])
              ? nodeOverrides
              : undefined;

          return (
            <MemoCanvasLayerItem
              key={node.id}
              node={node}
              maskIds={maskIds}
              frameIds={frameIds}
              ancestorTransformsKey={ancestorTransformsKey}
              ancestorTransformEntries={ancestorTransformEntries}
              ancestorPersistentKey={ancestorPersistentKey}
              nodeById={hasPersistentAncestor ? nodeById : undefined}
              maskPrefix={maskPrefix}
              components={isComponentInstance ? (components as ComponentDefinition[]) : EMPTY_COMPONENTS}
              componentById={isComponentInstance ? componentById : EMPTY_COMPONENT_MAP}
              assets={needsAssets ? assets : undefined}
              assetById={needsAssets ? assetById : undefined}
              tokens={isComponentInstance ? tokens : undefined}
              animationTimeMs={isComponentInstance ? animationTimeMs : undefined}
              nodeOverrides={relevantOverrides}
              instanceRigPosesByPath={isComponentInstance ? instanceRigPosesByPath : undefined}
              eraserMode={eraserMode}
              liveEraserMaskId={eraserMode === 'slice' ? liveEraserMaskId : undefined}
            />
          );
        })}
      </g>
    </>
  );
});

