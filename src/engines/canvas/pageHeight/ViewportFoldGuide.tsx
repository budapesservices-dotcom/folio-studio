export interface ViewportFoldGuideProps {
  docWidth: number;
  minHeight: number;
  effectiveHeight: number;
  zoom: number;
  invZoom?: number;
}

/**
 * Subtle dashed horizontal guide line at `minHeight` (above-the-fold marker),
 * rendered inside the main artboard SVG only when effective auto height exceeds minHeight.
 */
export function ViewportFoldGuide({
  docWidth,
  minHeight,
  effectiveHeight,
  zoom,
  invZoom,
}: ViewportFoldGuideProps) {
  if (effectiveHeight <= minHeight || minHeight <= 0 || docWidth <= 0) {
    return null;
  }

  const invScale =
    typeof invZoom === 'number' && Number.isFinite(invZoom) && invZoom > 0
      ? invZoom
      : 1 / Math.max(zoom, 0.25);
  const labelText = `Fold · ${Math.round(minHeight)}px`;
  const pillHeight = 18 * invScale;
  const pillWidth = (labelText.length * 6.2 + 14) * invScale;
  const pillX = Math.max(4 * invScale, docWidth - pillWidth - 8 * invScale);
  const pillY = minHeight - pillHeight - 4 * invScale;

  return (
    <g
      class="canvas-viewport-fold-guide"
      data-testid="viewport-fold-guide"
      pointer-events="none"
    >
      <line
        class="canvas-viewport-fold-line"
        x1={0}
        y1={minHeight}
        x2={docWidth}
        y2={minHeight}
        vector-effect="non-scaling-stroke"
      />
      <rect
        class="canvas-viewport-fold-badge-bg"
        x={pillX}
        y={pillY}
        width={pillWidth}
        height={pillHeight}
        rx={4 * invScale}
        ry={4 * invScale}
        vector-effect="non-scaling-stroke"
      />
      <text
        class="canvas-viewport-fold-badge-text"
        x={pillX + pillWidth / 2}
        y={pillY + pillHeight / 2}
        font-size={10 * invScale}
        text-anchor="middle"
        dominant-baseline="central"
      >
        {labelText}
      </text>
    </g>
  );
}
