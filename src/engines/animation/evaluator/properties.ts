import type {
  AnimatableProperty,
  DesignNode,
  VisualEffect,
} from '../../../core/document/types';
import { parseColorWithAlpha } from '../../../core/document/styling';
import { extractMorphSnapshotFromNode } from '../../../core/document/pathMorph';
import { clamp, roundTo2, roundTo3 } from './math';

export const MODERN_EFFECT_ANIMATABLE_PROPERTIES: readonly AnimatableProperty[] = Object.freeze([
  'layerBlur',
  'backdropBlur',
  'shadowOffsetX',
  'shadowOffsetY',
  'shadowBlur',
  'shadowSpread',
  'shadowOpacity',
  'brightness',
  'contrast',
  'saturate',
  'grayscale',
]);

export const ANIMATABLE_PROPERTIES: readonly AnimatableProperty[] = Object.freeze([
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'scale',
  'radius',
  'fill',
  'stroke',
  'strokeWidth',
  'pathMorph',
  'motionPathProgress',
  'motionPathStart',
  'motionPathEnd',
  'motionPathOffset',
  'trimStart',
  'trimEnd',
  'trimOffset',
  ...MODERN_EFFECT_ANIMATABLE_PROPERTIES,
]);

export const ANIMATABLE_PROPERTY_META: Readonly<Record<AnimatableProperty, {
  label: string;
  unit: string;
  step: number;
  min?: number;
  max?: number;
  kind: 'number' | 'color' | 'morph';
}>> = Object.freeze({
  x: { label: 'X', unit: 'px', step: 1, kind: 'number' },
  y: { label: 'Y', unit: 'px', step: 1, kind: 'number' },
  width: { label: 'W', unit: 'px', step: 1, min: 1, max: 20000, kind: 'number' },
  height: { label: 'H', unit: 'px', step: 1, min: 1, max: 20000, kind: 'number' },
  rotation: { label: 'Rotation', unit: 'deg', step: 1, kind: 'number' },
  opacity: { label: 'Opacity', unit: '', step: 0.05, min: 0, max: 1, kind: 'number' },
  scale: { label: 'Scale', unit: 'x', step: 0.05, min: 0.05, max: 5, kind: 'number' },
  radius: { label: 'Radius', unit: 'px', step: 1, min: 0, max: 2000, kind: 'number' },
  fill: { label: 'Fill', unit: '', step: 0, kind: 'color' },
  stroke: { label: 'Stroke', unit: '', step: 0, kind: 'color' },
  strokeWidth: { label: 'Stroke W', unit: 'px', step: 0.5, min: 0, max: 200, kind: 'number' },
  pathMorph: { label: 'Shape Points & Curves', unit: '', step: 0, kind: 'morph' },
  motionPathProgress: { label: 'Path Progress', unit: '%', step: 1, min: -1000, max: 1000, kind: 'number' },
  motionPathStart: { label: 'Path Start', unit: '%', step: 1, min: 0, max: 100, kind: 'number' },
  motionPathEnd: { label: 'Path End', unit: '%', step: 1, min: 0, max: 100, kind: 'number' },
  motionPathOffset: { label: 'Path Offset', unit: 'px', step: 1, min: -4000, max: 4000, kind: 'number' },
  trimStart: { label: 'Trim Start', unit: '%', step: 1, min: 0, max: 100, kind: 'number' },
  trimEnd: { label: 'Trim End', unit: '%', step: 1, min: 0, max: 100, kind: 'number' },
  trimOffset: { label: 'Trim Offset', unit: '%', step: 1, min: -1000, max: 1000, kind: 'number' },
  layerBlur: { label: 'Layer Blur', unit: 'px', step: 1, min: 0, max: 200, kind: 'number' },
  backdropBlur: { label: 'Backdrop Blur', unit: 'px', step: 1, min: 0, max: 200, kind: 'number' },
  shadowOffsetX: { label: 'Shadow X', unit: 'px', step: 1, min: -500, max: 500, kind: 'number' },
  shadowOffsetY: { label: 'Shadow Y', unit: 'px', step: 1, min: -500, max: 500, kind: 'number' },
  shadowBlur: { label: 'Shadow Blur', unit: 'px', step: 1, min: 0, max: 200, kind: 'number' },
  shadowSpread: { label: 'Shadow Spread', unit: 'px', step: 1, min: -100, max: 100, kind: 'number' },
  shadowOpacity: { label: 'Shadow Opacity', unit: '', step: 0.05, min: 0, max: 1, kind: 'number' },
  brightness: { label: 'Brightness', unit: '%', step: 1, min: 0, max: 300, kind: 'number' },
  contrast: { label: 'Contrast', unit: '%', step: 1, min: 0, max: 300, kind: 'number' },
  saturate: { label: 'Saturate', unit: '%', step: 1, min: 0, max: 300, kind: 'number' },
  grayscale: { label: 'Grayscale', unit: '%', step: 1, min: 0, max: 100, kind: 'number' },
});

export const MOTION_PATH_POSITION_PROPERTIES: readonly AnimatableProperty[] = Object.freeze([
  'x',
  'y',
]);

function normalizeAnimatableColor(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed || trimmed.toLowerCase() === 'none') return 'rgba(0, 0, 0, 0)';
  if (trimmed.toLowerCase() === 'transparent') return 'transparent';
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return trimmed;
  if (/^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/i.test(trimmed)) return trimmed;
  return fallback;
}

/**
 * Returns the core transform/appearance properties captured by one-click full-object
 * keyframing (without cluttering timelines with untouched Modern Effects).
 */
export function getCoreAnimatablePropertiesForNode(node: DesignNode): AnimatableProperty[] {
  const base: AnimatableProperty[] = ['x', 'y', 'width', 'height', 'rotation', 'opacity'];
  switch (node.type) {
    case 'rect':
    case 'frame':
      return [...base, 'radius', 'fill', 'stroke', 'strokeWidth'];
    case 'ellipse':
      return [...base, 'fill', 'stroke', 'strokeWidth'];
    case 'path':
      return [...base, 'fill', 'stroke', 'strokeWidth', 'pathMorph'];
    case 'text':
      return [...base, 'fill'];
    case 'image':
      return [...base, 'radius', 'stroke', 'strokeWidth'];
    case 'group':
    case 'component-instance':
    default:
      return base;
  }
}

/**
 * Returns the complete list of animatable properties supported by a given DesignNode
 * including all Modern Effects (Blur, Backdrop Blur, Drop Shadow, CSS Filters).
 */
export function getAnimatablePropertiesForNode(node: DesignNode): AnimatableProperty[] {
  return [...getCoreAnimatablePropertiesForNode(node), ...MODERN_EFFECT_ANIMATABLE_PROPERTIES];
}

export function getDefaultNodePropertyValue(node: DesignNode, property: AnimatableProperty): number | string {
  switch (property) {
    case 'x':
      return roundTo2(node.x);
    case 'y':
      return roundTo2(node.y);
    case 'width':
      return Math.max(1, roundTo2(node.width));
    case 'height':
      return Math.max(1, roundTo2(node.height));
    case 'opacity':
      return roundTo3(clamp(node.opacity ?? 1, 0, 1));
    case 'rotation':
      return roundTo2(node.rotation ?? 0);
    case 'scale':
      return 1;
    case 'radius':
      return 'style' in node && 'radius' in node.style && typeof node.style.radius === 'number'
        ? Math.max(0, roundTo2(node.style.radius))
        : 0;
    case 'fill': {
      if ('style' in node && 'fill' in node.style) {
        if (typeof node.style.fill === 'string' && node.style.fill.trim().length > 0) {
          return normalizeAnimatableColor(node.style.fill, '#4f8cff');
        }
        if ('fills' in node.style && Array.isArray(node.style.fills)) {
          const firstSolid = node.style.fills.find(
            (item): item is Extract<typeof item, { type: 'solid' }> => item.visible !== false && item.type === 'solid',
          );
          if (firstSolid && firstSolid.color) {
            return normalizeAnimatableColor(firstSolid.color, '#4f8cff');
          }
        }
        return 'rgba(0, 0, 0, 0)';
      }
      return '#4f8cff';
    }
    case 'stroke': {
      if ('style' in node && 'stroke' in node.style) {
        if (typeof node.style.stroke === 'string' && node.style.stroke.trim().length > 0) {
          return normalizeAnimatableColor(node.style.stroke, 'rgba(0, 0, 0, 0)');
        }
        if ('strokes' in node.style && Array.isArray(node.style.strokes)) {
          const firstStroke = node.style.strokes.find((item) => item.visible !== false && typeof item.color === 'string');
          if (firstStroke && firstStroke.color) {
            return normalizeAnimatableColor(firstStroke.color, 'rgba(0, 0, 0, 0)');
          }
        }
        return 'rgba(0, 0, 0, 0)';
      }
      return 'rgba(0, 0, 0, 0)';
    }
    case 'strokeWidth':
      return 'style' in node && 'strokeWidth' in node.style && typeof node.style.strokeWidth === 'number'
        ? Math.max(0, roundTo2(node.style.strokeWidth))
        : 0;
    case 'pathMorph':
      return extractMorphSnapshotFromNode(node) ?? '';
    case 'motionPathProgress':
      return 0;
    case 'motionPathStart':
      return 0;
    case 'motionPathEnd':
      return 100;
    case 'motionPathOffset':
      return 0;
    case 'trimStart':
      return 'style' in node && 'trimStart' in node.style && typeof node.style.trimStart === 'number'
        ? clamp(roundTo2(node.style.trimStart), 0, 100)
        : 0;
    case 'trimEnd':
      return 'style' in node && 'trimEnd' in node.style && typeof node.style.trimEnd === 'number'
        ? clamp(roundTo2(node.style.trimEnd), 0, 100)
        : 100;
    case 'trimOffset':
      return 'style' in node && 'trimOffset' in node.style && typeof node.style.trimOffset === 'number'
        ? clamp(roundTo2(node.style.trimOffset), -1000, 1000)
        : 0;
    case 'layerBlur': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'layer-blur' }> =>
          item.type === 'layer-blur' && item.visible !== false,
      );
      return fx ? Math.max(0, roundTo2(fx.radius)) : 0;
    }
    case 'backdropBlur': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'backdrop-blur' }> =>
          item.type === 'backdrop-blur' && item.visible !== false,
      );
      return fx ? Math.max(0, roundTo2(fx.radius)) : 0;
    }
    case 'shadowOffsetX': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'drop-shadow' }> =>
          item.type === 'drop-shadow' && item.visible !== false,
      );
      return fx ? roundTo2(fx.x) : 0;
    }
    case 'shadowOffsetY': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'drop-shadow' }> =>
          item.type === 'drop-shadow' && item.visible !== false,
      );
      return fx ? roundTo2(fx.y) : 0;
    }
    case 'shadowBlur': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'drop-shadow' }> =>
          item.type === 'drop-shadow' && item.visible !== false,
      );
      return fx ? Math.max(0, roundTo2(fx.blur)) : 0;
    }
    case 'shadowSpread': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'drop-shadow' }> =>
          item.type === 'drop-shadow' && item.visible !== false,
      );
      return fx ? roundTo2(fx.spread ?? 0) : 0;
    }
    case 'shadowOpacity': {
      const fx = (node.effects ?? []).find(
        (item): item is Extract<VisualEffect, { type: 'drop-shadow' }> =>
          item.type === 'drop-shadow' && item.visible !== false,
      );
      if (!fx) return 0;
      return roundTo3(parseColorWithAlpha(fx.color, '#0F172A').alpha);
    }
    case 'brightness':
      return Math.max(0, roundTo2(node.cssFilters?.brightness ?? 100));
    case 'contrast':
      return Math.max(0, roundTo2(node.cssFilters?.contrast ?? 100));
    case 'saturate':
      return Math.max(0, roundTo2(node.cssFilters?.saturate ?? 100));
    case 'grayscale':
      return Math.max(0, roundTo2(node.cssFilters?.grayscale ?? 0));
  }
}
