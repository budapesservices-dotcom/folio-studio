const CONTAINER_CAPTION_REFERENCE_AREA = 320 * 180;
const MIN_CONTAINER_CAPTION_SCALE = 0.32;
const CONTAINER_CAPTION_BASE_FONT_SIZE = 11;

export interface CanvasContainerCaptionMetrics {
  readonly scale: number;
  readonly fontSize: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

/** Keep section/frame/component captions proportional to their owner bounds. */
export function getCanvasContainerCaptionMetrics(
  width: number,
  height: number,
  captionLength = 0,
): CanvasContainerCaptionMetrics {
  const safeWidth = Number.isFinite(width) ? Math.max(1, width) : 1;
  const safeHeight = Number.isFinite(height) ? Math.max(1, height) : 1;
  const areaScale = Math.sqrt((safeWidth * safeHeight) / CONTAINER_CAPTION_REFERENCE_AREA);
  const widthScale = captionLength > 0 ? safeWidth / (captionLength * 6.1) : 1;
  const scale = Math.max(MIN_CONTAINER_CAPTION_SCALE, Math.min(1, areaScale, widthScale));
  return {
    scale,
    fontSize: CONTAINER_CAPTION_BASE_FONT_SIZE * scale,
    offsetX: 2 * scale,
    offsetY: 8 * scale,
  };
}

/** Convert HTML artboard-caption sizing and its pasteboard offset into screen pixels. */
export function getCanvasArtboardCaptionStyle(
  canvasUnitsPerPixel: number,
  pasteboardLeftUnits: number,
) {
  const safeUnitsPerPixel = Number.isFinite(canvasUnitsPerPixel)
    ? Math.max(0.001, canvasUnitsPerPixel)
    : 1;
  const pixelsPerCanvasUnit = 1 / safeUnitsPerPixel;
  const safePasteboardLeft = Number.isFinite(pasteboardLeftUnits) ? pasteboardLeftUnits : 0;
  const px = (value: number) => `${Number((value * pixelsPerCanvasUnit).toFixed(3))}px`;
  return {
    transform: `translateX(${px(safePasteboardLeft)})`,
    fontSize: px(CONTAINER_CAPTION_BASE_FONT_SIZE),
    lineHeight: px(12),
    letterSpacing: px(0.3),
    marginBottom: px(9),
  };
}
