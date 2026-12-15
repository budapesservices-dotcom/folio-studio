import type {
  AnimationClip,
  DesignNode,
  ScrollPinConfig,
  ScrollTriggerConfig,
} from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

const SCROLL_AXES = new Set(['vertical', 'horizontal']);
const SCROLL_EDGES = new Set(['start', 'center', 'end']);

export function validateScrollPinTargets(
  clips: readonly AnimationClip[],
  nodes: readonly DesignNode[],
  ownerLabel: string,
): string | null {
  for (const clip of clips) {
    const pin = clip.scrollTrigger?.pin;
    if (!pin?.enabled) continue;
    const target = nodes.find((node) => node.id === pin.targetNodeId);
    if (!target || target.type !== 'frame' || target.parentId != null) {
      return `Animation clip "${clip.name}" pin target must be a root Frame/Section ${ownerLabel}.`;
    }
  }
  return null;
}

export function isScrollPinConfig(value: unknown): value is ScrollPinConfig {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    isString(value.targetNodeId) &&
    value.targetNodeId.trim().length > 0 &&
    value.targetNodeId.length <= 128 &&
    (value.topPx === undefined ||
      (isFiniteNumber(value.topPx) && value.topPx >= -2000 && value.topPx <= 4000)) &&
    (value.zIndex === undefined ||
      (isFiniteNumber(value.zIndex) && Number.isInteger(value.zIndex) && value.zIndex >= -1000 && value.zIndex <= 10000)) &&
    (value.releaseSpacing === undefined || typeof value.releaseSpacing === 'boolean')
  );
}

function isScrollTriggerBoundary(value: unknown): boolean {
  return (
    isRecord(value) &&
    SCROLL_EDGES.has(String(value.triggerEdge)) &&
    SCROLL_EDGES.has(String(value.viewportEdge)) &&
    (value.offsetPx === undefined ||
      (isFiniteNumber(value.offsetPx) && value.offsetPx >= -20_000 && value.offsetPx <= 20_000))
  );
}

/** Validates persisted, browser-independent scroll-driver settings. */
export function isScrollTriggerConfig(value: unknown): value is ScrollTriggerConfig {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    SCROLL_AXES.has(String(value.axis)) &&
    (value.triggerNodeId === undefined ||
      (isString(value.triggerNodeId) && value.triggerNodeId.trim().length > 0 && value.triggerNodeId.length <= 128)) &&
    isScrollTriggerBoundary(value.start) &&
    isScrollTriggerBoundary(value.end) &&
    (value.pin === undefined || isScrollPinConfig(value.pin)) &&
    (!isRecord(value.pin) ||
      value.pin.enabled !== true ||
      (value.axis === 'vertical' && isString(value.triggerNodeId) && value.triggerNodeId.length > 0))
  );
}
