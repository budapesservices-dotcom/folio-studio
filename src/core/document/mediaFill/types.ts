/** Fit mode for Image and Video background fills (matches CSS object-fit). */
export type MediaFillFitMode = 'cover' | 'contain' | 'fill';

/** Image background fill layer bound to a Project Asset or validated external URL. */
export interface ImageFillPaint {
  id: string;
  type: 'image';
  /** Reference to a project AssetReference (`kind: 'image'`). */
  assetId?: string;
  /** Optional validated external HTTP(S) image URL. */
  url?: string;
  /** How the image fills the shape bounds (`cover` | `contain` | `fill`, default `cover`). */
  fit?: MediaFillFitMode;
  /** Horizontal focal position percentage in [0, 100] (default 50). */
  positionX?: number;
  /** Vertical focal position percentage in [0, 100] (default 50). */
  positionY?: number;
  /** Layer opacity in [0, 1] (default 1). */
  opacity?: number;
  /** Whether this paint layer is rendered (default true). */
  visible?: boolean;
}

/** Video background fill layer bound to a local MP4/WebM Project Asset or external URL. */
export interface VideoFillPaint {
  id: string;
  type: 'video';
  /** Reference to a project AssetReference (`kind: 'video'`). */
  assetId?: string;
  /** Optional validated external HTTP(S) video URL (MP4/WebM). */
  url?: string;
  /** Optional poster image AssetReference ID shown before playback or in static exports. */
  posterAssetId?: string;
  /** How the video fills the shape bounds (`cover` | `contain` | `fill`, default `cover`). */
  fit?: MediaFillFitMode;
  /** Horizontal focal position percentage in [0, 100] (default 50). */
  positionX?: number;
  /** Vertical focal position percentage in [0, 100] (default 50). */
  positionY?: number;
  /** Start playing automatically in live preview and exported HTML/React (default true). */
  autoplay?: boolean;
  /** Loop playback continuously (default true). */
  loop?: boolean;
  /** Mute audio track (default true; browsers require muted for reliable autoplay). */
  muted?: boolean;
  /** Layer opacity in [0, 1] (default 1). */
  opacity?: number;
  /** Whether this paint layer is rendered (default true). */
  visible?: boolean;
}

export type MediaFillPaint = ImageFillPaint | VideoFillPaint;

export interface ComputedMediaImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
