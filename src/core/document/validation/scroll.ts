import type {
  AnimationClip,
  DesignNode,
  ScrollPinConfig,
  ScrollSceneTransitionConfig,
  ScrollTriggerConfig,
} from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

const SCROLL_AXES = new Set(['vertical', 'horizontal']);
const SCROLL_EDGES = new Set(['start', 'center', 'end']);

export function validateScrollSceneTransitionTargets(
  clips: readonly AnimationClip[],
  nodes: readonly DesignNode[],
  ownerLabel: string,
): string | null {
  for (const clip of clips) {
    const transition = clip.scrollTrigger?.sceneTransition;
    if (!transition) continue;
    const viewport = nodes.find((node) => node.id === clip.scrollTrigger?.triggerNodeId);
    const rail = nodes.find((node) => node.id === transition.railNodeId);
    const validViewport =
      viewport?.type === 'frame' &&
      viewport.parentId == null &&
      viewport.onCanvas !== false &&
      viewport.visible;
    const validRail =
      rail &&
      (rail.type === 'frame' || rail.type === 'group') &&
      rail.parentId === viewport?.id &&
      rail.onCanvas !== false &&
      rail.visible;
    const scenes = nodes.filter((node) =>
      node.parentId === rail?.id &&
      node.type === 'frame' &&
      node.onCanvas !== false &&
      node.visible,
    );
    if (
      clip.scrollTrigger?.axis !== 'vertical' ||
      !validViewport ||
      !clip.scrollTrigger.pin?.enabled ||
      clip.scrollTrigger.pin.scope === 'element' ||
      clip.scrollTrigger.pin.targetNodeId !== viewport?.id ||
      !validRail ||
      scenes.length < 2
    ) {
      return `Animation clip "${clip.name}" horizontal scene rail must be a direct child of its pinned root Frame/Section viewport and contain at least two child Frames ${ownerLabel}.`;
    }
  }
  return null;
}

export function validateScrollPinTargets(
  clips: readonly AnimationClip[],
  nodes: readonly DesignNode[],
  ownerLabel: string,
): string | null {
  for (const clip of clips) {
    const pin = clip.scrollTrigger?.pin;
    if (!pin?.enabled) continue;
    const target = nodes.find((node) => node.id === pin.targetNodeId);
    const validElementTarget =
      pin.scope === 'element' &&
      target !== undefined &&
      target.onCanvas !== false &&
      target.visible;
    const validSectionTarget =
      pin.scope !== 'element' &&
      target?.type === 'frame' &&
      target.parentId == null;
    if (!validElementTarget && !validSectionTarget) {
      return pin.scope === 'element'
        ? `Animation clip "${clip.name}" element pin target must be a visible Canvas node ${ownerLabel}.`
        : `Animation clip "${clip.name}" pin target must be a root Frame/Section ${ownerLabel}.`;
    }
  }
  return validateScrollSceneTransitionTargets(clips, nodes, ownerLabel);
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
    (value.scope === undefined || value.scope === 'section' || value.scope === 'element') &&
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

export function isScrollSceneTransitionConfig(value: unknown): value is ScrollSceneTransitionConfig {
  return (
    isRecord(value) &&
    value.type === 'horizontal-rail' &&
    isString(value.railNodeId) &&
    value.railNodeId.trim().length > 0 &&
    value.railNodeId.length <= 128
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
      (value.axis === 'vertical' && isString(value.triggerNodeId) && value.triggerNodeId.length > 0)) &&
    (value.sceneTransition === undefined || isScrollSceneTransitionConfig(value.sceneTransition)) &&
    (!isRecord(value.sceneTransition) ||
      (value.axis === 'vertical' &&
        isString(value.triggerNodeId) &&
        isRecord(value.pin) &&
        value.pin.enabled === true &&
        value.pin.targetNodeId === value.triggerNodeId))
  );
}
