import type { JSX } from 'preact';
import { memo } from 'preact/compat';
import { isTransparentColor } from '../../core/document/styling';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
} from '../../core/document/types';
import {
  MaskedNodeArtwork,
  MemoDocumentMaskDefs,
  Surface3DFilteredGroupWrapper,
  type InstanceRigPoseMap,
} from './artwork';
import { buildSmoothSvgTrailPath } from './canvasHelpers';
import {
  buildCompositeGroupRenderPlan,
  stripInheritedClipIds,
  type CompositeRenderEntry,
} from './groupSurface3d';
import { getAncestorGroupSvgTransforms } from './transformUtils';
import type { PrototypeNodeOverride } from '../prototype/runtime';

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_NODES: DesignNode[] = [];
const EMPTY_COMPONENTS: ComponentDefinition[] = [];
const EMPTY_COMPONENT_MAP: ReadonlyMap<string, ComponentDefinition> = new Map();

interface MemoCanvasLayerItemProps {
  readonly node: DesignNode;
  readonly maskIds: readonly string[];
  readonly frameIds: readonly string[];
  readonly ancestorTransformsKey: string;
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
  ancestorTransformsKey,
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
  const ancestorTransforms = ancestorTransformsKey
    ? ancestorTransformsKey.split('\0')
    : EMPTY_STRING_ARRAY;
  const artwork = (
    <MaskedNodeArtwork
      node={node}
      nodes={EMPTY_NODES}
      components={components}
      assets={assets}
      maskPrefix={maskPrefix}
      resolvedMaskIds={maskIds}
      resolvedFrameIds={frameIds}
      resolvedAncestorTransforms={ancestorTransforms}
      componentById={componentById}
      assetById={assetById}
      tokens={tokens}
      animationTimeMs={animationTimeMs}
      nodeOverrides={nodeOverrides}
      instanceRigPosesByPath={instanceRigPosesByPath}
    />
  );
  if (eraserMode === 'slice' && liveEraserMaskId) {
    return <g mask={`url(#${liveEraserMaskId})`}>{artwork}</g>;
  }
  if (eraserMode === 'object') {
    return <g opacity={0.18}>{artwork}</g>;
  }
  return artwork;
});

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
  const artboardClipId = `${maskPrefix}--artboard-clip`;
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

  const renderSingleNode = (
    node: DesignNode,
    stopAtAncestorId?: string,
    inheritedMaskIds: readonly string[] = EMPTY_STRING_ARRAY,
    inheritedFrameIds: readonly string[] = EMPTY_STRING_ARRAY,
  ): JSX.Element | null => {
    if (inlineEditNodeId === node.id || hiddenNodeIds?.has(node.id)) return null;
    const isEraserTarget = Boolean(liveEraserPreview?.targetNodeIds.has(node.id));
    const eraserMode: 'none' | 'slice' | 'object' =
      hasLiveSliceMask && isEraserTarget
        ? 'slice'
        : liveEraserPreview?.mode === 'object' && isEraserTarget
          ? 'object'
          : 'none';
    const rawMaskIds = clipMaskMap.get(node.id) ?? EMPTY_STRING_ARRAY;
    const rawFrameIds = frameClipMap.get(node.id) ?? EMPTY_STRING_ARRAY;
    const maskIds =
      inheritedMaskIds.length > 0 ? stripInheritedClipIds(rawMaskIds, inheritedMaskIds) : rawMaskIds;
    const frameIds =
      inheritedFrameIds.length > 0 ? stripInheritedClipIds(rawFrameIds, inheritedFrameIds) : rawFrameIds;
    const ancestorTransforms = node.parentId
      ? getAncestorGroupSvgTransforms(node, nodeById, nodeOverrides, '', stopAtAncestorId)
      : EMPTY_STRING_ARRAY;
    const ancestorTransformsKey =
      ancestorTransforms.length === 0 ? '' : ancestorTransforms.join('\0');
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
  };

  const renderCompositeEntries = (
    entries: readonly CompositeRenderEntry[],
    inheritedMaskIds: readonly string[] = EMPTY_STRING_ARRAY,
    inheritedFrameIds: readonly string[] = EMPTY_STRING_ARRAY,
  ): (JSX.Element | null)[] =>
    entries.map((entry) => {
      if (entry.kind === 'node') {
        return renderSingleNode(entry.node, entry.stopAtAncestorId, inheritedMaskIds, inheritedFrameIds);
      }
      const { group, stopAtAncestorId, entries: childEntries } = entry;
      if (hiddenNodeIds?.has(group.id)) return null;
      const allGroupMaskIds = clipMaskMap.get(group.id) ?? EMPTY_STRING_ARRAY;
      const allGroupFrameIds = frameClipMap.get(group.id) ?? EMPTY_STRING_ARRAY;
      const renderedChildren = renderCompositeEntries(
        childEntries,
        allGroupMaskIds,
        allGroupFrameIds,
      );

      return (
        <Surface3DFilteredGroupWrapper
          key={`s3d-group-${group.id}`}
          group={group}
          maskPrefix={maskPrefix}
          nodeById={nodeById}
          clipMaskMap={clipMaskMap}
          frameClipMap={frameClipMap}
          stopAtAncestorId={stopAtAncestorId}
          inheritedMaskIds={inheritedMaskIds}
          inheritedFrameIds={inheritedFrameIds}
          nodeOverrides={nodeOverrides}
        >
          {renderedChildren}
        </Surface3DFilteredGroupWrapper>
      );
    });

  const compositePlan = buildCompositeGroupRenderPlan(renderNodes, nodeById);

  return (
    <>
      <defs>
        <clipPath id={artboardClipId}>
          <rect x="0" y="0" width={width} height={height} />
        </clipPath>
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
      <g clip-path={`url(#${artboardClipId})`}>
        {compositePlan
          ? renderCompositeEntries(compositePlan)
          : renderNodes.map((node) => renderSingleNode(node))}
      </g>
    </>
  );
});

