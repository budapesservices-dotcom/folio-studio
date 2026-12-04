import type {
  AnimationClip,
  AnimationTrack,
  DesignNode,
  FolioPage,
  MotionPathBinding,
} from '../../../core/document/types';
import { createDefaultMotionPathForNode } from '../../../core/document/pathStudio';
import { createMotionId, roundTo2 } from './math';

export interface MotionPresetDefinition {
  id: 'hero-entrance' | 'orbit-float' | 'pulse-glow' | 'motion-path-cruise' | 'trim-logo-reveal';
  name: string;
  description: string;
  durationMs: number;
  loop: boolean;
}

export const MOTION_PRESETS: readonly MotionPresetDefinition[] = Object.freeze([
  {
    id: 'hero-entrance',
    name: 'Hero Entrance',
    description: 'Smooth staggered fade-up reveal with spring lift',
    durationMs: 1200,
    loop: false,
  },
  {
    id: 'orbit-float',
    name: 'Orbit Float',
    description: 'Continuous gentle vertical float and subtle rotation',
    durationMs: 2400,
    loop: true,
  },
  {
    id: 'pulse-glow',
    name: 'Pulse Glow',
    description: 'Rhythmic scale and opacity breath loop',
    durationMs: 1600,
    loop: true,
  },
  {
    id: 'motion-path-cruise',
    name: 'Motion Path Cruise',
    description: 'Follows an editable cubic Bézier trajectory with constant speed and auto-orient',
    durationMs: 2400,
    loop: true,
  },
  {
    id: 'trim-logo-reveal',
    name: 'Trim Path Reveal',
    description: 'Progressively draws vector and shape strokes from 0% to 100%',
    durationMs: 1400,
    loop: false,
  },
]);

/**
 * Builds a ready-to-play AnimationClip from a preset targeting selected nodes (or top visible page nodes).
 */
export function buildPresetClipForPage(
  page: FolioPage,
  presetId: MotionPresetDefinition['id'],
  preferredNodeIds: readonly string[] = [],
  clipId?: string,
): AnimationClip {
  const candidates = preferredNodeIds.length > 0
    ? preferredNodeIds
        .map((id) => page.document.nodes.find((n) => n.id === id))
        .filter((n): n is DesignNode => Boolean(n && n.visible && n.onCanvas !== false))
    : page.document.nodes.filter((n) => n.visible && n.onCanvas !== false && n.type !== 'frame').slice(0, 3);

  const fallbackNodes = candidates.length > 0
    ? candidates
    : page.document.nodes.filter((n) => n.visible).slice(0, 2);

  const now = new Date().toISOString();

  if (presetId === 'orbit-float') {
    const tracks: AnimationTrack[] = [];
    fallbackNodes.forEach((node, idx) => {
      const baseY = roundTo2(node.y);
      const offset = idx % 2 === 0 ? -14 : 12;
      tracks.push({
        id: `track-orbit-y-${node.id}`,
        targetNodeId: node.id,
        property: 'y',
        keyframes: [
          { id: `kf-oy-0-${idx}`, timeMs: 0, value: baseY, easing: 'linear' },
          { id: `kf-oy-1-${idx}`, timeMs: 1200, value: roundTo2(baseY + offset), easing: 'ease-in-out' },
          { id: `kf-oy-2-${idx}`, timeMs: 2400, value: baseY, easing: 'ease-in-out' },
        ],
      });
      tracks.push({
        id: `track-orbit-rot-${node.id}`,
        targetNodeId: node.id,
        property: 'rotation',
        keyframes: [
          { id: `kf-or-0-${idx}`, timeMs: 0, value: roundTo2(node.rotation), easing: 'linear' },
          { id: `kf-or-1-${idx}`, timeMs: 1200, value: roundTo2(node.rotation + (idx % 2 === 0 ? 3 : -3)), easing: 'ease-in-out' },
          { id: `kf-or-2-${idx}`, timeMs: 2400, value: roundTo2(node.rotation), easing: 'ease-in-out' },
        ],
      });
    });
    return {
      id: clipId ?? createMotionId('clip'),
      name: 'Orbit Float',
      pageId: page.id,
      durationMs: 2400,
      loop: true,
      autoplay: false,
      tracks,
      createdAt: now,
      updatedAt: now,
    };
  }

  if (presetId === 'pulse-glow') {
    const tracks: AnimationTrack[] = [];
    fallbackNodes.forEach((node, idx) => {
      const baseOpacity = roundTo2(node.opacity ?? 1);
      tracks.push({
        id: `track-pulse-scale-${node.id}`,
        targetNodeId: node.id,
        property: 'scale',
        keyframes: [
          { id: `kf-ps-0-${idx}`, timeMs: 0, value: 1, easing: 'linear' },
          { id: `kf-ps-1-${idx}`, timeMs: 800, value: 1.07, easing: 'ease-in-out' },
          { id: `kf-ps-2-${idx}`, timeMs: 1600, value: 1, easing: 'ease-in-out' },
        ],
      });
      tracks.push({
        id: `track-pulse-op-${node.id}`,
        targetNodeId: node.id,
        property: 'opacity',
        keyframes: [
          { id: `kf-po-0-${idx}`, timeMs: 0, value: baseOpacity, easing: 'linear' },
          { id: `kf-po-1-${idx}`, timeMs: 800, value: roundTo2(Math.max(0.55, baseOpacity * 0.72)), easing: 'ease-in-out' },
          { id: `kf-po-2-${idx}`, timeMs: 1600, value: baseOpacity, easing: 'ease-in-out' },
        ],
      });
    });
    return {
      id: clipId ?? createMotionId('clip'),
      name: 'Pulse Glow',
      pageId: page.id,
      durationMs: 1600,
      loop: true,
      autoplay: false,
      tracks,
      createdAt: now,
      updatedAt: now,
    };
  }

  if (presetId === 'motion-path-cruise') {
    const primary = fallbackNodes[0];
    const motionPaths: MotionPathBinding[] = [];
    const tracks: AnimationTrack[] = [];
    if (primary) {
      const binding = createDefaultMotionPathForNode(
        primary,
        page.document.width,
        page.document.height,
      );
      motionPaths.push(binding);
      tracks.push({
        id: `track-mp-prog-${primary.id}`,
        targetNodeId: primary.id,
        property: 'motionPathProgress',
        keyframes: [
          { id: `kf-mp-0-${primary.id}`, timeMs: 0, value: 0, easing: 'linear' },
          { id: `kf-mp-1-${primary.id}`, timeMs: 2400, value: 100, easing: 'ease-in-out' },
        ],
      });
    }
    return {
      id: clipId ?? createMotionId('clip'),
      name: 'Motion Path Cruise',
      pageId: page.id,
      durationMs: 2400,
      loop: true,
      autoplay: false,
      tracks,
      motionPaths,
      createdAt: now,
      updatedAt: now,
    };
  }

  if (presetId === 'trim-logo-reveal') {
    const trimTargets = fallbackNodes.filter(
      (n) => n.type === 'path' || n.type === 'rect' || n.type === 'frame' || n.type === 'ellipse',
    );
    const tracks: AnimationTrack[] = [];
    trimTargets.forEach((node, idx) => {
      const delay = Math.min(400, idx * 160);
      const end = Math.min(1400, delay + 900);
      tracks.push({
        id: `track-trim-end-${node.id}`,
        targetNodeId: node.id,
        property: 'trimEnd',
        trimMode: 'sequential',
        keyframes: [
          ...(delay > 0 ? [{ id: `kf-te-pre-${idx}`, timeMs: 0, value: 0, easing: 'linear' as const }] : []),
          { id: `kf-te-0-${idx}`, timeMs: delay, value: 0, easing: 'linear' },
          { id: `kf-te-1-${idx}`, timeMs: end, value: 100, easing: 'ease-in-out' },
        ],
      });
    });
    return {
      id: clipId ?? createMotionId('clip'),
      name: 'Trim Path Reveal',
      pageId: page.id,
      durationMs: 1400,
      loop: false,
      autoplay: false,
      tracks,
      createdAt: now,
      updatedAt: now,
    };
  }

  // Default: Hero Entrance (staggered fade-up + spring lift)
  const tracks: AnimationTrack[] = [];
  fallbackNodes.forEach((node, idx) => {
    const delay = Math.min(400, idx * 140);
    const end = Math.min(1200, delay + 720);
    const baseY = roundTo2(node.y);
    const baseOpacity = roundTo2(node.opacity ?? 1);
    tracks.push({
      id: `track-hero-y-${node.id}`,
      targetNodeId: node.id,
      property: 'y',
      keyframes: [
        ...(delay > 0 ? [{ id: `kf-hy-pre-${idx}`, timeMs: 0, value: roundTo2(baseY + 36), easing: 'linear' as const }] : []),
        { id: `kf-hy-0-${idx}`, timeMs: delay, value: roundTo2(baseY + 36), easing: 'linear' },
        { id: `kf-hy-1-${idx}`, timeMs: end, value: baseY, easing: 'spring' },
      ],
    });
    tracks.push({
      id: `track-hero-op-${node.id}`,
      targetNodeId: node.id,
      property: 'opacity',
      keyframes: [
        ...(delay > 0 ? [{ id: `kf-ho-pre-${idx}`, timeMs: 0, value: 0, easing: 'linear' as const }] : []),
        { id: `kf-ho-0-${idx}`, timeMs: delay, value: 0, easing: 'linear' },
        { id: `kf-ho-1-${idx}`, timeMs: Math.min(1200, delay + 540), value: baseOpacity, easing: 'ease-out' },
      ],
    });
  });

  return {
    id: clipId ?? createMotionId('clip'),
    name: 'Hero Entrance',
    pageId: page.id,
    durationMs: 1200,
    loop: false,
    autoplay: true,
    tracks,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Creates the deterministic starter "Hero Entrance" animation clip for the interactive starter page.
 */
export function createStarterHeroEntranceClip(page: FolioPage): AnimationClip {
  const card = page.document.nodes.find((n) => n.name === 'Visual card');
  const sun = page.document.nodes.find((n) => n.name === 'Sun');
  const caption = page.document.nodes.find((n) => n.name === 'Card caption');
  const targets = [card, sun, caption].filter((n): n is DesignNode => Boolean(n));
  return buildPresetClipForPage(
    page,
    'hero-entrance',
    targets.map((n) => n.id),
    'clip-hero-entrance',
  );
}
