import type { JSX } from 'preact';
import {
  computeMediaFillImageRect,
  mediaFillToSvgPreserveAspectRatio,
  resolveMediaFillSourceUrl,
} from '../../../core/document/mediaFill';
import type {
  AssetReference,
  DesignNode,
  MediaFillPaint,
} from '../../../core/document/types';
import { buildRoundedRectSvgPath, serializePathPointsToSvgD } from '../../../core/document/vector';
import { resolveAssetDisplayUrl } from '../../../core/persistence/assetStore';

type MediaFillableNode = Extract<DesignNode, { type: 'frame' | 'rect' | 'ellipse' | 'path' }>;

function sanitizeClipSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function buildMediaFillClipId(maskPrefix: string, nodeId: string): string {
  return `${maskPrefix}--mediafill--${sanitizeClipSegment(nodeId)}`;
}

/**
 * Emits an SVG `<clipPath>` matching the exact rendered silhouette of a shape or path
 * so Image and Video fills clip cleanly to rounded corners, ellipses, or vector contours.
 */
export function buildMediaFillClipDef(
  node: MediaFillableNode,
  maskPrefix: string,
): JSX.Element {
  const clipId = buildMediaFillClipId(maskPrefix, node.id);

  if (node.type === 'ellipse') {
    return (
      <clipPath key={clipId} id={clipId} clipPathUnits="userSpaceOnUse">
        <ellipse
          cx={node.x + node.width / 2}
          cy={node.y + node.height / 2}
          rx={Math.max(0, node.width / 2)}
          ry={Math.max(0, node.height / 2)}
        />
      </clipPath>
    );
  }

  if (node.type === 'path') {
    const pathD = serializePathPointsToSvgD(node.points, node.closed, node.subpaths);
    return (
      <clipPath key={clipId} id={clipId} clipPathUnits="userSpaceOnUse">
        <path d={pathD} clip-rule={node.style.fillRule ?? 'nonzero'} />
      </clipPath>
    );
  }

  const rx = node.style.radius ?? 0;
  const cornerRadii = node.style.cornerRadii;
  return (
    <clipPath key={clipId} id={clipId} clipPathUnits="userSpaceOnUse">
      {cornerRadii ? (
        <path d={buildRoundedRectSvgPath(node.x, node.y, node.width, node.height, cornerRadii)} />
      ) : (
        <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={rx} />
      )}
    </clipPath>
  );
}

export interface RenderMediaFillLayerParams {
  node: MediaFillableNode;
  paint: MediaFillPaint;
  index: number;
  maskPrefix: string;
  assetById?: ReadonlyMap<string, AssetReference>;
  /** True when rendered inside a `<g transform="translate(x y)">` (PathNode). */
  localOrigin?: boolean;
}

/**
 * Renders a single `ImageFillPaint` or `VideoFillPaint` layer clipped to the node's
 * geometry, preserving exact multi-fill z-order alongside solid and gradient layers.
 */
export function renderMediaFillLayer({
  node,
  paint,
  index,
  maskPrefix,
  assetById,
  localOrigin = false,
}: RenderMediaFillLayerParams): JSX.Element {
  const bx = localOrigin ? 0 : node.x;
  const by = localOrigin ? 0 : node.y;
  const bw = Math.max(0, node.width);
  const bh = Math.max(0, node.height);
  const clipId = buildMediaFillClipId(maskPrefix, node.id);
  const key = `${node.id}-media-fill-${index}-${paint.id}`;

  const linkedAsset = paint.assetId ? assetById?.get(paint.assetId) : undefined;
  const resolvedUrl = resolveMediaFillSourceUrl(paint, {
    assetById,
    resolveAssetUrl: (asset) => resolveAssetDisplayUrl(asset) ?? '',
  });
  const opacity = paint.opacity ?? 1;
  const fit = paint.fit ?? 'cover';
  const posX = paint.positionX ?? 50;
  const posY = paint.positionY ?? 50;

  if (!resolvedUrl) {
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const badgeR = Math.max(10, Math.min(20, Math.min(bw, bh) * 0.16));
    return (
      <g key={key} clip-path={`url(#${clipId})`} opacity={opacity}>
        <rect x={bx} y={by} width={bw} height={bh} fill="#1E2433" />
        <line x1={bx} y1={by} x2={bx + bw} y2={by + bh} stroke="#2E364D" stroke-width="1" pointer-events="none" />
        <line x1={bx + bw} y1={by} x2={bx} y2={by + bh} stroke="#2E364D" stroke-width="1" pointer-events="none" />
        {bw >= 36 && bh >= 36 && (
          <g pointer-events="none">
            <circle cx={cx} cy={cy} r={badgeR} fill="rgba(15, 19, 28, 0.78)" stroke="#475569" stroke-width="1" />
            {paint.type === 'video' ? (
              <polygon
                points={`${cx - badgeR * 0.25},${cy - badgeR * 0.35} ${cx + badgeR * 0.42},${cy} ${cx - badgeR * 0.25},${cy + badgeR * 0.35}`}
                fill="#A5B4FC"
              />
            ) : (
              <path
                d={`M ${cx - badgeR * 0.42} ${cy + badgeR * 0.32} L ${cx - badgeR * 0.12} ${cy - badgeR * 0.08} L ${cx + badgeR * 0.1} ${cy + badgeR * 0.14} L ${cx + badgeR * 0.26} ${cy - badgeR * 0.04} L ${cx + badgeR * 0.45} ${cy + badgeR * 0.32} Z`}
                fill="#A5B4FC"
              />
            )}
          </g>
        )}
      </g>
    );
  }

  if (paint.type === 'image') {
    const hasNaturalSize = Boolean(linkedAsset?.width && linkedAsset?.height);
    const rect = hasNaturalSize
      ? computeMediaFillImageRect(
          bx,
          by,
          bw,
          bh,
          linkedAsset?.width,
          linkedAsset?.height,
          fit,
          posX,
          posY,
        )
      : { x: bx, y: by, width: bw, height: bh };
    const preserveAspectRatio = hasNaturalSize
      ? 'none'
      : mediaFillToSvgPreserveAspectRatio(fit, posX, posY);

    return (
      <g key={key} clip-path={`url(#${clipId})`}>
        <image
          href={resolvedUrl}
          x={rect.x}
          y={rect.y}
          width={rect.width}
          height={rect.height}
          preserveAspectRatio={preserveAspectRatio}
          opacity={opacity}
        />
      </g>
    );
  }

  const posterAsset = paint.posterAssetId ? assetById?.get(paint.posterAssetId) : undefined;
  const posterUrl = posterAsset ? (resolveAssetDisplayUrl(posterAsset) ?? undefined) : undefined;

  return (
    <g key={key} clip-path={`url(#${clipId})`}>
      <foreignObject x={bx} y={by} width={bw} height={bh} pointer-events="none">
        <div
          style={{
            width: '100%',
            height: '100%',
            overflow: 'hidden',
            pointerEvents: 'none',
          }}
        >
          <video
            src={resolvedUrl}
            poster={posterUrl}
            autoPlay={paint.autoplay !== false}
            loop={paint.loop !== false}
            muted={true}
            playsInline={true}
            preload="auto"
            style={{
              width: '100%',
              height: '100%',
              objectFit: fit,
              objectPosition: `${posX}% ${posY}%`,
              opacity,
              display: 'block',
              pointerEvents: 'none',
            }}
          />
        </div>
      </foreignObject>
      <rect x={bx} y={by} width={bw} height={bh} fill="transparent" pointer-events="all" />
    </g>
  );
}
