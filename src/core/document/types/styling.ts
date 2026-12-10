import type { CssLengthUnit } from '../cssUnits';
import type {
  ImageFillPaint,
  MediaFillFitMode,
  MediaFillPaint,
  VideoFillPaint,
} from '../mediaFill/types';

export type { ImageFillPaint, MediaFillFitMode, MediaFillPaint, VideoFillPaint };

export type InteractiveStateId = 'default' | 'hover' | 'active' | 'focus' | 'disabled';
export type PseudoStateKey = Exclude<InteractiveStateId, 'default'>;
export type TransitionPreset = 'none' | 'fast' | 'smooth' | 'bouncy';
export type NodeCursorType = 'default' | 'pointer' | 'grab' | 'text' | 'not-allowed';
export type BorderLineStyle = 'solid' | 'dashed' | 'dotted';

export interface NodeTransitionConfig {
  preset: TransitionPreset;
  durationMs?: number;
  durationUnit?: 'ms' | 's';
}

export interface NodeStateOverride {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
  radius?: number;
  scale?: number;
  translateY?: number;
  shadowPreset?: 'none' | 'soft' | 'medium' | 'hard' | 'neon-glow';
}

export interface NodeCssFilters {
  brightness?: number;
  contrast?: number;
  saturate?: number;
  grayscale?: number;
}

export interface BorderSideStyle {
  width: number;
  widthUnit?: CssLengthUnit;
  color: string;
  style?: BorderLineStyle;
}

export interface BorderSidesConfig {
  top?: BorderSideStyle;
  right?: BorderSideStyle;
  bottom?: BorderSideStyle;
  left?: BorderSideStyle;
}

export interface CornerRadiiConfig {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export interface NodeTokenBindings {
  fill?: string;
  stroke?: string;
  radius?: string;
  gap?: string;
  padding?: string;
  fontSize?: string;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export interface GradientStop {
  /** Stop position along gradient axis in [0, 1]. */
  offset: number;
  color: string;
  opacity?: number;
}

export type FillPaint =
  | {
      id: string;
      type: 'solid';
      color: string;
      opacity?: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'linear-gradient';
      /** CSS gradient angle in degrees (0 = bottom-to-top, 90 = left-to-right, 135 = diagonal). */
      angle: number;
      stops: GradientStop[];
      opacity?: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'radial-gradient';
      /** Normalized center coordinates & radius in [0, 1] (default 0.5, 0.5, 0.5). */
      cx?: number;
      cy?: number;
      r?: number;
      stops: GradientStop[];
      opacity?: number;
      visible?: boolean;
    }
  | ImageFillPaint
  | VideoFillPaint;

export type VisualEffect =
  | {
      id: string;
      type: 'drop-shadow';
      x: number;
      y: number;
      blur: number;
      spread?: number;
      color: string;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'inner-shadow';
      x: number;
      y: number;
      blur: number;
      spread?: number;
      color: string;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'layer-blur';
      radius: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'backdrop-blur';
      radius: number;
      visible?: boolean;
    };

export type Surface3DBevelStyle =
  | 'inner'
  | 'outer'
  | 'pillow'
  | 'glass-rim'
  | 'deboss'
  | 'recessed'
  | 'engraved'
  | 'groove'
  | 'chisel';

export type Surface3DPresetId =
  | 'custom'
  | 'soft-clay'
  | 'glass-rim'
  | 'tactile-button'
  | 'hard-emboss'
  | 'matte-pillow'
  | 'soft-deboss'
  | 'recessed-well'
  | 'engraved-metal'
  | 'milled-groove'
  | 'chisel-cut'
  | 'isometric-card'
  | 'extruded-badge'
  | 'holographic-card';

export interface Surface3DLighting {
  azimuth: number;
  elevation: number;
  intensity: number;
  specular: number;
  ambient: number;
  lightColor: string;
  shadowColor: string;
}

export interface Surface3DBevel {
  style: Surface3DBevelStyle;
  depth: number;
  softness: number;
  strength: number;
}

export interface Surface3DTilt {
  enabled: boolean;
  perspective: number;
  rotateX: number;
  rotateY: number;
}

export interface Surface3DExtrusion {
  enabled: boolean;
  depth: number;
  color?: string;
  autoShade: boolean;
  shadeStrength: number;
}

export interface Surface3DInteractive {
  enabled: boolean;
  maxTilt: number;
  perspective: number;
  scaleOnHover: number;
  glare: boolean;
  glareOpacity: number;
  speedMs: number;
  reverse?: boolean;
}

export interface NodeSurface3D {
  enabled: boolean;
  preset?: Surface3DPresetId;
  lighting: Surface3DLighting;
  bevel: Surface3DBevel;
  tilt?: Surface3DTilt;
  extrusion?: Surface3DExtrusion;
  interactive?: Surface3DInteractive;
}

export type StrokeAlign = 'inside' | 'center' | 'outside';
export type ClipMaskMode = 'inside' | 'outside';
export type DrawMaskMode = 'normal' | 'inside' | 'outside';

export type TrimPathMode = 'simultaneous' | 'sequential';

export interface ShapeStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeWidthUnit?: CssLengthUnit;
  strokeStyle?: BorderLineStyle;
  strokeDasharray?: string;
  strokeAlign?: StrokeAlign;
  /** Optional per-side CSS border definitions (top/right/bottom/left). */
  borderSides?: BorderSidesConfig;
  radius?: number;
  radiusUnit?: CssLengthUnit;
  /** Optional individual corner radii (TL/TR/BR/BL). */
  cornerRadii?: CornerRadiiConfig;
  /** Optional ordered multi-fill paint stack (bottom-to-top; falls back to `fill` when omitted). */
  fills?: FillPaint[];
  /** Optional Trim Path start percentage (0..100, default 0). */
  trimStart?: number;
  /** Optional Trim Path end percentage (0..100, default 100). */
  trimEnd?: number;
  /** Optional Trim Path offset percentage (-1000..1000, wraps modulo 100, default 0). */
  trimOffset?: number;
  /** How Trim Path distributes across contours (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
}

export interface PathStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeLinecap?: 'butt' | 'round' | 'square';
  strokeLinejoin?: 'miter' | 'round' | 'bevel';
  strokeDasharray?: string;
  strokeAlign?: StrokeAlign;
  fillRule?: 'nonzero' | 'evenodd';
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /** Optional ordered multi-fill paint stack (bottom-to-top; falls back to `fill` when omitted). */
  fills?: FillPaint[];
  /** Optional Trim Path start percentage (0..100, default 0). */
  trimStart?: number;
  /** Optional Trim Path end percentage (0..100, default 100). */
  trimEnd?: number;
  /** Optional Trim Path offset percentage (-1000..1000, wraps modulo 100, default 0). */
  trimOffset?: number;
  /** How Trim Path distributes across multi-contour paths (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
}

export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type TextVerticalAlign = 'top' | 'middle' | 'bottom';
export type TextWrapMode = 'wrap' | 'nowrap';
export type TextTransform = 'none' | 'uppercase' | 'lowercase' | 'capitalize';
export type TextDecoration = 'none' | 'underline' | 'line-through';

export type ImageFitMode = 'cover' | 'contain' | 'fill';

export interface ImageStyle {
  fit: ImageFitMode;
  /** Horizontal focal position percentage (0..100, default 50). */
  objectPositionX?: number;
  /** Vertical focal position percentage (0..100, default 50). */
  objectPositionY?: number;
  radius?: number;
  radiusUnit?: CssLengthUnit;
  cornerRadii?: CornerRadiiConfig;
  stroke?: string;
  strokeWidth?: number;
  strokeWidthUnit?: CssLengthUnit;
  strokeStyle?: BorderLineStyle;
  borderSides?: BorderSidesConfig;
}
