export interface ViewportFoldGuideProps {
  readonly docWidth: number;
  readonly minHeight: number;
  readonly effectiveHeight: number;
  readonly invZoom: number;
}

/**
 * Subtle dashed horizontal above-the-fold guide rendered at `y = minHeight`
 * inside the main artboard SVG whenever an auto-growing page expands past its
 * viewport floor height.
 */
export function ViewportFoldGuide({
  docWidth,
  minHeight,
  effectiveHeight,
  invZoom,
}: ViewportFoldGuideProps) {
  if (effectiveHeight <= minHeight || minHeight <= 0) {
    return null;
  }

  const scale = Math.max(0.25, invZoom);
  const labelText = `FOLD · ${Math.round(minHeight)}px`;
  const pillWidth = (labelText.length * 6.4 + 14) * scale;
  const pillHeight = 18 * scale;
  const pillX = Math.max(8 * scale, docWidth - pillWidth - 10 * scale);
  const pillY = minHeight - pillHeight - 5 * scale;

  return (
    <g
      class="canvas-viewport-fold-guide"
      data-testid="canvas-viewport-fold-guide"
      data-fold-y={Math.round(minHeight)}
      aria-hidden="true"
      style={{ pointerEvents: 'none' }}
    >
      <line
        class="canvas-viewport-fold-line"
        x1={0}
        y1={minHeight}
        x2={docWidth}
        y2={minHeight}
        stroke-width={1.25}
      />
      <g class="canvas-viewport-fold-badge">
        <rect
          x={pillX}
          y={pillY}
          width={pillWidth}
          height={pillHeight}
          rx={4 * scale}
        />
        <text
          x={pillX + pillWidth * 0.5}
          y={pillY + pillHeight * 0.5 + 3.4 * scale}
          text-anchor="middle"
          font-size={9.5 * scale}
        >
          {labelText}
        </text>
      </g>
    </g>
  );
}
