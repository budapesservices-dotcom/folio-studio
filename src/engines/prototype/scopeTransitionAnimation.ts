import type {
  DesignNode,
  FolioDocument,
  PrototypeStateDef,
} from '../../core/document/types';
import { hasPersistentVisualTransform } from '../../core/transform';
import type { PrototypeNodeOverride } from './overrideResolution';
import {
  interpolateFillColor,
  interpolateOpacityValue,
  interpolateTransformChannels,
} from './layerTransition';
import type { TransformVisualValues } from './transformValue';

export interface PrototypeScopeAnimationTrack {
  readonly nodeId: string;
  readonly fromTransform?: TransformVisualValues;
  readonly toTransform?: TransformVisualValues;
  readonly transformOrigin?: string;
  readonly fromOpacity?: number;
  readonly toOpacity?: number;
  readonly fromFill?: string;
  readonly toFill?: string;
  readonly fromStroke?: string;
  readonly toStroke?: string;
}

const TRANSFORM_KEYS = ['x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY', 'visualOffset'] as const;

function propertyOverride(state: PrototypeStateDef | undefined, nodeId: string): Record<string, unknown> {
  return state?.propertyOverrides[nodeId] ?? {};
}

function readNumber(patch: Record<string, unknown>, key: string, fallback: number): number {
  const value = patch[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readBaseStyle(node: DesignNode, key: 'fill' | 'stroke'): string | undefined {
  if (!('style' in node) || !node.style) return undefined;
  const value = (node.style as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function readOpacity(node: DesignNode, patch: Record<string, unknown>): number {
  return readNumber(patch, 'opacity', node.opacity ?? 1);
}

function buildTransformChannels(node: DesignNode, patch: Record<string, unknown>): TransformVisualValues {
  const baseX = node.x;
  const baseY = node.y;
  const baseWidth = Math.max(0.0001, node.width);
  const baseHeight = Math.max(0.0001, node.height);
  const width = Math.max(0.0001, readNumber(patch, 'width', node.width));
  const height = Math.max(0.0001, readNumber(patch, 'height', node.height));
  const x = readNumber(patch, 'x', node.x);
  const y = readNumber(patch, 'y', node.y);
  const baseScaleX = node.scaleX ?? 1;
  const baseScaleY = node.scaleY ?? 1;
  const scaleX = (width / baseWidth) * (readNumber(patch, 'scaleX', baseScaleX) / (Math.abs(baseScaleX) < 0.0001 ? 1 : baseScaleX));
  const scaleY = (height / baseHeight) * (readNumber(patch, 'scaleY', baseScaleY) / (Math.abs(baseScaleY) < 0.0001 ? 1 : baseScaleY));
  const baseRotation = node.rotation ?? 0;
  const targetRotation = readNumber(patch, 'rotation', baseRotation);
  const persistentTransform = hasPersistentVisualTransform(node);
  const baseOffset = node.visualOffset ?? { x: 0, y: 0 };
  const offsetValue = patch.visualOffset;
  const targetOffset = offsetValue && typeof offsetValue === 'object'
    ? offsetValue as { x?: unknown; y?: unknown }
    : baseOffset;
  const visualOffsetX = typeof targetOffset.x === 'number' && Number.isFinite(targetOffset.x) ? targetOffset.x : baseOffset.x;
  const visualOffsetY = typeof targetOffset.y === 'number' && Number.isFinite(targetOffset.y) ? targetOffset.y : baseOffset.y;

  const translateX =
    x + width / 2 - (baseX + node.width / 2) + (visualOffsetX - baseOffset.x);
  const translateY =
    y + height / 2 - (baseY + node.height / 2) + (visualOffsetY - baseOffset.y);
  const rotate = persistentTransform ? targetRotation - baseRotation : targetRotation;

  return {
    translateX,
    translateY,
    rotate,
    scaleX,
    scaleY,
    uniformScale: Math.abs(scaleX - scaleY) < 0.0005,
  };
}

/** Build immutable per-node numeric tracks from two AST states without cloning the document. */
export function createPrototypeScopeAnimationTracks(
  document: FolioDocument,
  fromState: PrototypeStateDef,
  toState: PrototypeStateDef,
): PrototypeScopeAnimationTrack[] {
  const nodeById = new Map(document.nodes.map((node) => [node.id, node]));
  const nodeIds = new Set([
    ...Object.keys(fromState.propertyOverrides),
    ...Object.keys(toState.propertyOverrides),
  ]);
  const tracks: PrototypeScopeAnimationTrack[] = [];

  for (const nodeId of nodeIds) {
    const node = nodeById.get(nodeId);
    if (!node) continue;
    const from = propertyOverride(fromState, nodeId);
    const to = propertyOverride(toState, nodeId);
    const fromChannels = buildTransformChannels(node, from);
    const toChannels = buildTransformChannels(node, to);
    const transformChanged = TRANSFORM_KEYS.some((key) => from[key] !== to[key]);
    const fromOpacity = readOpacity(node, from);
    const toOpacity = readOpacity(node, to);
    const fromFill = typeof from.fill === 'string' ? from.fill : readBaseStyle(node, 'fill');
    const toFill = typeof to.fill === 'string' ? to.fill : readBaseStyle(node, 'fill');
    const fromStroke = typeof from.stroke === 'string' ? from.stroke : readBaseStyle(node, 'stroke');
    const toStroke = typeof to.stroke === 'string' ? to.stroke : readBaseStyle(node, 'stroke');
    const opacityChanged = fromOpacity !== toOpacity;
    const fillChanged = fromFill !== toFill && typeof fromFill === 'string' && typeof toFill === 'string';
    const strokeChanged = fromStroke !== toStroke && typeof fromStroke === 'string' && typeof toStroke === 'string';

    if (!transformChanged && !opacityChanged && !fillChanged && !strokeChanged) continue;
    tracks.push({
      nodeId,
      ...(transformChanged ? { fromTransform: fromChannels, toTransform: toChannels } : {}),
      ...(typeof to.transformOrigin === 'string' ? { transformOrigin: to.transformOrigin } : {}),
      ...(opacityChanged ? { fromOpacity, toOpacity } : {}),
      ...(fillChanged ? { fromFill, toFill } : {}),
      ...(strokeChanged ? { fromStroke, toStroke } : {}),
    });
  }
  return tracks;
}

/** Samples tracks into Canvas overrides for one imperative animation frame. */
export function samplePrototypeScopeAnimationTracks(
  tracks: readonly PrototypeScopeAnimationTrack[],
  easedProgress: number,
  rawProgress: number,
): Record<string, PrototypeNodeOverride> {
  const result: Record<string, PrototypeNodeOverride> = {};
  for (const track of tracks) {
    const override: PrototypeNodeOverride = {};
    if (track.fromTransform && track.toTransform) {
      const channels = interpolateTransformChannels(
        track.fromTransform,
        track.toTransform,
        easedProgress,
        rawProgress,
      );
      if (channels) override.transformChannels = channels;
      if (track.transformOrigin) override.transformOrigin = track.transformOrigin;
    }
    if (track.fromOpacity !== undefined && track.toOpacity !== undefined) {
      override.opacity = interpolateOpacityValue(
        track.fromOpacity,
        track.toOpacity,
        easedProgress,
        rawProgress,
      );
    }
    if (track.fromFill !== undefined && track.toFill !== undefined) {
      override.fill = interpolateFillColor(track.fromFill, track.toFill, easedProgress, rawProgress);
    }
    if (track.fromStroke !== undefined && track.toStroke !== undefined) {
      override.stroke = interpolateFillColor(track.fromStroke, track.toStroke, easedProgress, rawProgress);
    }
    if (Object.keys(override).length > 0) result[track.nodeId] = override;
  }
  return result;
}
