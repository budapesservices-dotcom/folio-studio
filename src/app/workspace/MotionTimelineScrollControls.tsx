import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnimationClip,
  AnimationEasingPreset,
  FrameNode,
  DesignNode,
  ScrollEdge,
  ScrollTriggerBoundary,
  ScrollTriggerConfig,
  ScrollPinConfig,
} from '../../core/document/types';
import {
  buildHorizontalSceneTransitionClip,
  readHorizontalSceneTransitionOptions,
  resolveHorizontalSceneSchedule,
  type HorizontalSceneTransitionOptions,
} from '../../engines/animation/scrollSceneTransitions';
import {
  buildMultiObjectScrollChoreography,
  buildScrollMotionPreset,
  type MultiObjectScrollChoreographyObjectOptions,
  type ScrollMotionDirection,
  type ScrollMotionPreset,
} from '../../engines/animation/scrollMotionPresets';

interface MotionTimelineScrollControlsProps {
  activeClip: AnimationClip | null;
  nodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  onUpdateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
  onClose: () => void;
}

type BoundaryName = 'start' | 'end';
type ScrollPreviewPhaseName = 'move' | 'hold' | 'zoom' | 'fade';
type MultiScrollObjectDraft = {
  delayPercent?: string;
  moveDurationPercent?: string;
  holdDurationPercent?: string;
  zoomDurationPercent?: string;
  fadeDurationPercent?: string;
  moveEasing?: AnimationEasingPreset;
  zoomEasing?: AnimationEasingPreset;
  fadeEasing?: AnimationEasingPreset;
  phaseStartPercent?: Partial<Record<ScrollPreviewPhaseName, string>>;
};
type MultiScrollObjectDraftKey = keyof MultiScrollObjectDraft;
type HorizontalSceneTimingDraft = {
  dwellPercent?: string;
  enterDurationPercent?: string;
  enterEasing?: AnimationEasingPreset;
};
type HorizontalSceneScheduleDrag = {
  pointerId: number;
  boundary: 'dwell-enter' | 'enter-dwell';
  sceneIndex: number;
  firstSceneId: string;
  secondSceneId: string;
  startClientX: number;
  trackWidth: number;
  startBoundaryPercent: number;
  minBoundaryPercent: number;
  maxBoundaryPercent: number;
  firstSegmentStartPercent: number;
  secondSegmentEndPercent: number;
};
type MultiScrollTimelineDrag = {
  pointerId: number;
  nodeId: string;
  mode: 'move' | 'resize';
  phaseName: ScrollPreviewPhaseName;
  startClientX: number;
  trackWidth: number;
  scaleEnd: number;
  startValue: number;
  minValue: number;
  maxValue: number;
  endPercent: number;
  phaseSchedule: Array<{ name: ScrollPreviewPhaseName; start: number; duration: number }>;
};

const MULTI_SCROLL_PHASE_DRAFT_KEYS: Record<ScrollPreviewPhaseName, MultiScrollObjectDraftKey> = {
  move: 'moveDurationPercent',
  hold: 'holdDurationPercent',
  zoom: 'zoomDurationPercent',
  fade: 'fadeDurationPercent',
};

const MULTI_SCROLL_PHASE_LIMITS: Record<ScrollPreviewPhaseName, { min: number; max: number }> = {
  move: { min: 5, max: 70 },
  hold: { min: 0, max: 50 },
  zoom: { min: 1, max: 60 },
  fade: { min: 1, max: 60 },
};

const MULTI_SCROLL_EASING_OPTIONS: ReadonlyArray<{ value: AnimationEasingPreset; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease', label: 'Ease' },
  { value: 'ease-in', label: 'Ease In' },
  { value: 'ease-out', label: 'Ease Out' },
  { value: 'ease-in-out', label: 'Ease In Out' },
  { value: 'ease-in-sine', label: 'Sine In' },
  { value: 'ease-out-sine', label: 'Sine Out' },
  { value: 'ease-in-out-sine', label: 'Sine In Out' },
  { value: 'ease-in-cubic', label: 'Cubic In' },
  { value: 'ease-out-cubic', label: 'Cubic Out' },
  { value: 'ease-in-out-cubic', label: 'Cubic In Out' },
  { value: 'framer-smooth', label: 'Framer Smooth' },
  { value: 'snappy-ui', label: 'Snappy UI' },
  { value: 'spring-gentle', label: 'Spring Gentle' },
  { value: 'spring-snappy', label: 'Spring Snappy' },
  { value: 'bounce-out', label: 'Bounce Out' },
];

function parseScrollPreviewNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}


const DEFAULT_START: ScrollTriggerBoundary = {
  triggerEdge: 'start',
  viewportEdge: 'end',
};
const DEFAULT_END: ScrollTriggerBoundary = {
  triggerEdge: 'end',
  viewportEdge: 'start',
};

function createDefaultTrigger(
  selectedNodeIds: readonly string[],
  nodes: readonly DesignNode[],
): ScrollTriggerConfig {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const selectedTrigger = selectedNodeIds.find((id) => nodeIds.has(id));
  return {
    enabled: false,
    axis: 'vertical',
    ...(selectedTrigger ? { triggerNodeId: selectedTrigger } : {}),
    start: { ...DEFAULT_START },
    end: { ...DEFAULT_END },
  };
}

export function MotionTimelineScrollControls({
  activeClip,
  nodes,
  selectedNodeIds,
  onUpdateClip,
  onClose,
}: MotionTimelineScrollControlsProps) {
  const fallback = useMemo(
    () => createDefaultTrigger(selectedNodeIds, nodes),
    [selectedNodeIds, nodes],
  );
  const config = activeClip?.scrollTrigger ?? fallback;
  const rootFrames = nodes.filter((node) => node.type === 'frame' && node.parentId == null && node.onCanvas !== false);
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const horizontalRails = useMemo(() => nodes.filter((node) => {
    if ((node.type !== 'frame' && node.type !== 'group') || !node.parentId || node.onCanvas === false || !node.visible) return false;
    const viewport = nodesById.get(node.parentId);
    if (!viewport || viewport.type !== 'frame' || viewport.parentId != null || viewport.onCanvas === false || !viewport.visible) return false;
    const scenes = nodes.filter((candidate) =>
      candidate.parentId === node.id && candidate.type === 'frame' && candidate.onCanvas !== false && candidate.visible,
    );
    const contentRight = Math.max(0, ...scenes.map((scene) => scene.x + scene.width));
    return scenes.length >= 2 && scenes.every((scene) => scene.x >= -0.5) && contentRight > viewport.width;
  }), [nodes, nodesById]);
  const scrollTargets = useMemo(
    () => nodes.filter((node) => node.onCanvas !== false && node.visible),
    [nodes],
  );
  const scrollContainers = useMemo(
    () => nodes.filter((node) => node.type === 'frame' && node.onCanvas !== false && node.visible),
    [nodes],
  );
  const scrollTriggerTargets = useMemo(() => {
    const containerId = config.scrollContainerNodeId;
    if (!containerId) return scrollTargets;
    return scrollTargets.filter((node) => {
      let current: DesignNode | undefined = node;
      const visited = new Set<string>();
      while (current && !visited.has(current.id)) {
        if (current.id === containerId) return true;
        visited.add(current.id);
        current = current.parentId ? nodesById.get(current.parentId) : undefined;
      }
      return false;
    });
  }, [scrollTargets, nodesById, config.scrollContainerNodeId]);
  const preferredScrollTargetId = selectedNodeIds.find((id) =>
    scrollTargets.some((node) => node.id === id),
  );
  const [scrollTargetNodeId, setScrollTargetNodeId] = useState(
    preferredScrollTargetId ?? scrollTargets[0]?.id ?? '',
  );
  const [scrollPreset, setScrollPreset] = useState<ScrollMotionPreset>('move-hold-zoom');
  const [scrollDirection, setScrollDirection] = useState<ScrollMotionDirection>('up');
  const [scrollDistanceDraft, setScrollDistanceDraft] = useState('180');
  const [scrollScaleDraft, setScrollScaleDraft] = useState('1.25');
  const [scrollHoldDraft, setScrollHoldDraft] = useState('55');
  const [scrollMotionFeedback, setScrollMotionFeedback] = useState('');
  const selectedChoreographyTargets = useMemo(() => {
    const nodesById = new Map(scrollTargets.map((node) => [node.id, node]));
    return [...new Set(selectedNodeIds)]
      .map((id) => nodesById.get(id))
      .filter((node): node is DesignNode => Boolean(node));
  }, [scrollTargets, selectedNodeIds]);
  const [multiScrollDirection, setMultiScrollDirection] = useState<ScrollMotionDirection>('up');
  const [multiScrollDistanceDraft, setMultiScrollDistanceDraft] = useState('140');
  const [multiScrollStaggerDraft, setMultiScrollStaggerDraft] = useState('6');
  const [multiScrollMoveDraft, setMultiScrollMoveDraft] = useState('22');
  const [multiScrollHoldDraft, setMultiScrollHoldDraft] = useState('12');
  const [multiScrollZoomDraft, setMultiScrollZoomDraft] = useState('24');
  const [multiScrollFadeDraft, setMultiScrollFadeDraft] = useState('20');
  const [multiScrollScaleDraft, setMultiScrollScaleDraft] = useState('1.25');
  const [multiScrollOpacityDraft, setMultiScrollOpacityDraft] = useState('0');
  const [multiScrollObjectDrafts, setMultiScrollObjectDrafts] = useState<Record<string, MultiScrollObjectDraft>>({});
  const [multiScrollTimelineDrag, setMultiScrollTimelineDrag] = useState<MultiScrollTimelineDrag | null>(null);
  const [multiScrollFeedback, setMultiScrollFeedback] = useState('');
  const updateMultiScrollObjectDraft = (
    nodeId: string,
    key: MultiScrollObjectDraftKey,
    value: string,
  ) => {
    setMultiScrollObjectDrafts((current) => ({
      ...current,
      [nodeId]: { ...current[nodeId], [key]: value },
    }));
  };
  const resetMultiScrollObjectDraft = (nodeId: string) => {
    setMultiScrollObjectDrafts((current) => {
      const next = { ...current };
      delete next[nodeId];
      return next;
    });
  };
  const multiScrollPreview = useMemo(() => {
    const move = parseScrollPreviewNumber(multiScrollMoveDraft);
    const hold = parseScrollPreviewNumber(multiScrollHoldDraft);
    const zoom = parseScrollPreviewNumber(multiScrollZoomDraft);
    const fade = parseScrollPreviewNumber(multiScrollFadeDraft);
    const stagger = parseScrollPreviewNumber(multiScrollStaggerDraft);
    if ([move, hold, zoom, fade, stagger].some((value) => value === null)) {
      return { valid: false as const, scaleEnd: 100, rows: [] as Array<{
        id: string;
        name: string;
        index: number;
        delayPercent: number;
        phases: Array<{ name: ScrollPreviewPhaseName; label: string; start: number; duration: number; easing: AnimationEasingPreset }>;
        endPercent: number;
      }> };
    }
    const parseOverride = (raw: string | undefined, fallback: number): number | null => {
      if (raw === undefined || !raw.trim()) return fallback;
      return parseScrollPreviewNumber(raw);
    };
    const targets = selectedChoreographyTargets.slice(0, 12);
    const rows = targets.map((node, index) => {
      const draft = multiScrollObjectDrafts[node.id] ?? {};
      const delay = parseOverride(draft.delayPercent, index * stagger!);
      const moveDuration = parseOverride(draft.moveDurationPercent, move!);
      const holdDuration = parseOverride(draft.holdDurationPercent, hold!);
      const zoomDuration = parseOverride(draft.zoomDurationPercent, zoom!);
      const fadeDuration = parseOverride(draft.fadeDurationPercent, fade!);
      if ([delay, moveDuration, holdDuration, zoomDuration, fadeDuration].some((value) => value === null)) {
        return null;
      }
      const moveStart = parseOverride(draft.phaseStartPercent?.move, delay!);
      const holdStart = parseOverride(draft.phaseStartPercent?.hold, moveStart! + moveDuration!);
      const zoomStart = parseOverride(draft.phaseStartPercent?.zoom, holdStart! + holdDuration!);
      const fadeStart = parseOverride(draft.phaseStartPercent?.fade, zoomStart! + zoomDuration!);
      if ([moveStart, holdStart, zoomStart, fadeStart].some((value) => value === null)) return null;
      const phases: Array<{ name: ScrollPreviewPhaseName; label: string; start: number; duration: number; easing: AnimationEasingPreset }> = [
        { name: 'move', label: 'Move', start: moveStart!, duration: moveDuration!, easing: draft.moveEasing ?? 'linear' },
        { name: 'hold', label: 'Hold', start: holdStart!, duration: holdDuration!, easing: 'linear' },
        { name: 'zoom', label: 'Zoom', start: zoomStart!, duration: zoomDuration!, easing: draft.zoomEasing ?? 'linear' },
        { name: 'fade', label: 'Fade', start: fadeStart!, duration: fadeDuration!, easing: draft.fadeEasing ?? 'linear' },
      ];
      const endPercent = Math.max(...phases.map((phase) => phase.start + phase.duration));
      return {
        id: node.id,
        name: node.name || `Object ${index + 1}`,
        index,
        delayPercent: moveStart!,
        phases,
        endPercent,
      };
    });
    if (rows.some((row) => row === null)) {
      return { valid: false as const, scaleEnd: 100, rows: [] as Array<{
        id: string;
        name: string;
        index: number;
        delayPercent: number;
        phases: Array<{ name: ScrollPreviewPhaseName; label: string; start: number; duration: number; easing: AnimationEasingPreset }>;
        endPercent: number;
      }> };
    }
    const validRows = rows.filter((row): row is NonNullable<typeof row> => row !== null);
    const scheduleEnd = validRows.reduce(
      (max, row) => Math.max(max, ...row.phases.map((phase) => phase.start + phase.duration)),
      0,
    );
    const scaleEnd = Math.max(100, Math.ceil(scheduleEnd / 25) * 25);
    return { valid: true as const, scaleEnd, rows: validRows };
  }, [
    selectedChoreographyTargets,
    multiScrollObjectDrafts,
    multiScrollMoveDraft,
    multiScrollHoldDraft,
    multiScrollZoomDraft,
    multiScrollFadeDraft,
    multiScrollStaggerDraft,
  ]);
  const multiScrollPreviewTicks = Array.from(
    { length: Math.floor(multiScrollPreview.scaleEnd / 25) + 1 },
    (_, index) => index * 25,
  );

  const getTimelineDragRange = (
    row: (typeof multiScrollPreview.rows)[number],
    mode: 'move' | 'resize',
    phaseName: ScrollPreviewPhaseName,
  ) => {
    const phaseIndex = row.phases.findIndex((phase) => phase.name === phaseName);
    const phase = row.phases[phaseIndex];
    if (!phase) return { startValue: 0, minValue: 0, maxValue: 0 };
    if (mode === 'move') {
      const previous = row.phases[phaseIndex - 1];
      const previousEnd = previous ? previous.start + previous.duration : 0;
      return {
        startValue: phase.start,
        minValue: previousEnd - phase.start,
        maxValue: Math.max(0, 100 - row.endPercent),
      };
    }
    const limits = MULTI_SCROLL_PHASE_LIMITS[phaseName];
    return {
      startValue: phase.duration,
      minValue: limits.min,
      maxValue: Math.max(limits.min, Math.min(limits.max, phase.duration + 100 - row.endPercent)),
    };
  };

  const applyPhaseBlockMove = (
    row: (typeof multiScrollPreview.rows)[number],
    phaseName: ScrollPreviewPhaseName,
    requestedDelta: number,
  ) => {
    const range = getTimelineDragRange(row, 'move', phaseName);
    const delta = Math.max(range.minValue, Math.min(range.maxValue, requestedDelta));
    const phaseIndex = row.phases.findIndex((phase) => phase.name === phaseName);
    if (phaseIndex < 0 || Math.abs(delta) < 0.001) return;
    setMultiScrollObjectDrafts((current) => {
      const existing = current[row.id] ?? {};
      const phaseStartPercent = { ...existing.phaseStartPercent };
      let delayPercent = existing.delayPercent;
      for (const phase of row.phases.slice(phaseIndex)) {
        const nextStart = String(Math.round((phase.start + delta) * 100) / 100);
        if (phase.name === 'move') delayPercent = nextStart;
        else phaseStartPercent[phase.name] = nextStart;
      }
      return {
        ...current,
        [row.id]: {
          ...existing,
          ...(delayPercent !== undefined ? { delayPercent } : {}),
          phaseStartPercent,
        },
      };
    });
  };

  const applyPhaseDurationResize = (
    row: (typeof multiScrollPreview.rows)[number],
    phaseName: ScrollPreviewPhaseName,
    requestedDuration: number,
  ) => {
    const range = getTimelineDragRange(row, 'resize', phaseName);
    const nextDuration = Math.max(range.minValue, Math.min(range.maxValue, requestedDuration));
    const phase = row.phases.find((candidate) => candidate.name === phaseName);
    if (!phase) return;
    const delta = nextDuration - phase.duration;
    const phaseIndex = row.phases.findIndex((candidate) => candidate.name === phaseName);
    const durationKey = MULTI_SCROLL_PHASE_DRAFT_KEYS[phaseName];
    const nextDurationDraft = String(Math.round(nextDuration * 100) / 100);
    setMultiScrollObjectDrafts((current) => {
      const existing = current[row.id] ?? {};
      const phaseStartPercent = { ...existing.phaseStartPercent };
      for (const laterPhase of row.phases.slice(phaseIndex + 1)) {
        phaseStartPercent[laterPhase.name] = String(Math.round((laterPhase.start + delta) * 100) / 100);
      }
      return {
        ...current,
        [row.id]: {
          ...existing,
          [durationKey]: nextDurationDraft,
          phaseStartPercent,
        },
      };
    });
  };

  const nudgeTimelineBoundary = (
    row: (typeof multiScrollPreview.rows)[number],
    edge: 'start' | 'end',
    phaseName: ScrollPreviewPhaseName,
    delta: number,
  ) => {
    if (edge === 'start') {
      applyPhaseBlockMove(row, phaseName, delta);
      return;
    }
    const phase = row.phases.find((candidate) => candidate.name === phaseName);
    if (phase) applyPhaseDurationResize(row, phaseName, phase.duration + delta);
  };

  const beginMultiScrollTimelineDrag = (
    event: JSX.TargetedPointerEvent<HTMLDivElement>,
    mode: 'move' | 'resize',
    phaseName: ScrollPreviewPhaseName,
  ) => {
    const rowId = event.currentTarget.dataset.scrollObjectTrack;
    const row = multiScrollPreview.rows.find((candidate) => candidate.id === rowId);
    if (!row) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const range = getTimelineDragRange(row, mode, phaseName);
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setMultiScrollTimelineDrag({
      pointerId: event.pointerId,
      nodeId: row.id,
      mode,
      phaseName,
      startClientX: event.clientX,
      trackWidth: bounds.width,
      scaleEnd: multiScrollPreview.scaleEnd,
      endPercent: row.endPercent,
      phaseSchedule: row.phases.map((phase) => ({
        name: phase.name,
        start: phase.start,
        duration: phase.duration,
      })),
      ...range,
    });
  };

  const handleMultiScrollPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const handle = target?.closest('[data-scroll-drag-handle]') as HTMLElement | null;
    if (handle) {
      const edge = handle.dataset.scrollDragEdge;
      const phaseName = handle.dataset.scrollDragPhase as ScrollPreviewPhaseName | undefined;
      if (!phaseName || !(phaseName in MULTI_SCROLL_PHASE_LIMITS)) return;
      beginMultiScrollTimelineDrag(event, edge === 'end' ? 'resize' : 'move', phaseName);
      return;
    }
    const phaseBody = target?.closest('[data-scroll-phase-body]') as HTMLElement | null;
    const bodyPhaseName = phaseBody?.dataset.scrollPhaseBody as ScrollPreviewPhaseName | undefined;
    if (bodyPhaseName && bodyPhaseName in MULTI_SCROLL_PHASE_LIMITS) {
      beginMultiScrollTimelineDrag(event, 'move', bodyPhaseName);
    }
  };

  const handleMultiScrollPointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const drag = multiScrollTimelineDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaPercent = ((event.clientX - drag.startClientX) / drag.trackWidth) * drag.scaleEnd;
    const requested = drag.startValue + deltaPercent;
    const row = {
      id: drag.nodeId,
      delayPercent: drag.phaseSchedule[0]?.start ?? 0,
      phases: drag.phaseSchedule,
      endPercent: drag.endPercent,
    } as (typeof multiScrollPreview.rows)[number];
    if (drag.mode === 'move') {
      applyPhaseBlockMove(row, drag.phaseName, requested - drag.startValue);
    } else {
      applyPhaseDurationResize(row, drag.phaseName, requested);
    }
  };

  const finishMultiScrollPointerDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!multiScrollTimelineDrag || multiScrollTimelineDrag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setMultiScrollTimelineDrag(null);
  };

  const preferredRailId = selectedNodeIds.find((id) => horizontalRails.some((node) => node.id === id));
  const [sceneRailNodeId, setSceneRailNodeId] = useState(preferredRailId ?? horizontalRails[0]?.id ?? '');
  const [sceneTransitionFeedback, setSceneTransitionFeedback] = useState('');
  useEffect(() => {
    setSceneRailNodeId((current) =>
      horizontalRails.some((node) => node.id === current)
        ? current
        : (preferredRailId ?? horizontalRails[0]?.id ?? ''),
    );
  }, [activeClip?.id, preferredRailId, horizontalRails]);
  const sceneRailScenes = useMemo(
    () => nodes
      .filter((node): node is FrameNode =>
        node.parentId === sceneRailNodeId &&
        node.type === 'frame' &&
        node.onCanvas !== false &&
        node.visible,
      )
      .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id)),
    [nodes, sceneRailNodeId],
  );
  const [sceneTransitionTravelDraft, setSceneTransitionTravelDraft] = useState('16');
  const [sceneTransitionSceneDrafts, setSceneTransitionSceneDrafts] = useState<Record<string, HorizontalSceneTimingDraft>>({});
  const sceneScheduleDragRef = useRef<HorizontalSceneScheduleDrag | null>(null);
  const updateSceneTransitionDwell = (sceneId: string, value: string) => {
    setSceneTransitionSceneDrafts((current) => ({
      ...current,
      [sceneId]: { ...current[sceneId], dwellPercent: value },
    }));
  };
  const updateSceneTransitionEasing = (sceneId: string, value: AnimationEasingPreset) => {
    setSceneTransitionSceneDrafts((current) => ({
      ...current,
      [sceneId]: { ...current[sceneId], enterEasing: value },
    }));
  };
  const updateSceneTransitionEnterDuration = (sceneId: string, value: string) => {
    setSceneTransitionSceneDrafts((current) => ({
      ...current,
      [sceneId]: { ...current[sceneId], enterDurationPercent: value },
    }));
  };
  const resetSceneTransitionTiming = (sceneId: string) => {
    setSceneTransitionSceneDrafts((current) => {
      const next = { ...current };
      if (next[sceneId]) {
        const draft = { ...next[sceneId] };
        delete draft.dwellPercent;
        delete draft.enterDurationPercent;
        if (Object.keys(draft).length) next[sceneId] = draft;
        else delete next[sceneId];
      }
      return next;
    });
  };
  const sceneTransitionTimingOptions = useMemo<HorizontalSceneTransitionOptions | null>(() => {
    const travelPercent = parseScrollPreviewNumber(sceneTransitionTravelDraft);
    if (travelPercent === null) return null;
    const perScene: Record<string, { dwellPercent?: number; enterDurationPercent?: number; enterEasing?: AnimationEasingPreset }> = {};
    for (const scene of sceneRailScenes) {
      const draft = sceneTransitionSceneDrafts[scene.id];
      if (!draft) continue;
      const dwellRaw = draft.dwellPercent;
      const dwellPercent = dwellRaw !== undefined && dwellRaw.trim()
        ? (parseScrollPreviewNumber(dwellRaw) ?? Number.NaN)
        : undefined;
      const enterRaw = draft.enterDurationPercent;
      const enterDurationPercent = enterRaw !== undefined && enterRaw.trim()
        ? (parseScrollPreviewNumber(enterRaw) ?? Number.NaN)
        : undefined;
      perScene[scene.id] = {
        ...(dwellPercent !== undefined ? { dwellPercent } : {}),
        ...(enterDurationPercent !== undefined ? { enterDurationPercent } : {}),
        ...(draft.enterEasing ? { enterEasing: draft.enterEasing } : {}),
      };
    }
    return { travelPercent, perScene };
  }, [sceneTransitionTravelDraft, sceneTransitionSceneDrafts, sceneRailScenes]);
  const sceneTransitionSchedule = useMemo(
    () => sceneTransitionTimingOptions
      ? resolveHorizontalSceneSchedule(sceneRailScenes.map((scene) => scene.id), sceneTransitionTimingOptions)
      : { ok: false as const, reason: 'Isi durasi Travel dengan angka valid.' },
    [sceneRailScenes, sceneTransitionTimingOptions],
  );
  useEffect(() => {
    if (!activeClip) {
      setSceneTransitionTravelDraft('16');
      setSceneTransitionSceneDrafts({});
      return;
    }
    const restored = readHorizontalSceneTransitionOptions(activeClip, nodes, sceneRailNodeId);
    if (!restored) {
      setSceneTransitionTravelDraft('16');
      setSceneTransitionSceneDrafts({});
      return;
    }
    setSceneTransitionTravelDraft(String(restored.travelPercent));
    const restoredDrafts: Record<string, HorizontalSceneTimingDraft> = {};
    for (const [index, scene] of sceneRailScenes.entries()) {
      const timing = restored.perScene?.[scene.id];
      if (!timing) continue;
      restoredDrafts[scene.id] = {
        ...(timing.dwellPercent !== undefined ? { dwellPercent: String(timing.dwellPercent) } : {}),
        ...(timing.enterDurationPercent !== undefined && timing.enterDurationPercent !== restored.travelPercent
          ? { enterDurationPercent: String(timing.enterDurationPercent) }
          : {}),
        ...(index > 0 && timing.enterEasing && timing.enterEasing !== 'linear'
          ? { enterEasing: timing.enterEasing as AnimationEasingPreset }
          : {}),
      };
    }
    setSceneTransitionSceneDrafts(restoredDrafts);
  }, [activeClip?.id, activeClip?.durationMs, activeClip?.tracks, activeClip?.scrollTrigger, nodes, sceneRailNodeId, sceneRailScenes]);

  const beginSceneScheduleDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const handle = target?.closest('[data-scene-boundary-type]') as HTMLElement | null;
    if (!handle || !sceneTransitionSchedule.ok) return;
    const boundary = handle.dataset.sceneBoundaryType;
    const sceneIndex = Number(handle.dataset.sceneBoundaryIndex);
    if (!Number.isInteger(sceneIndex)) return;
    const scene = sceneTransitionSchedule.scenes[sceneIndex];
    if (!scene) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;

    let drag: HorizontalSceneScheduleDrag | null = null;
    if (boundary === 'dwell-enter') {
      const nextScene = sceneTransitionSchedule.scenes[sceneIndex + 1];
      if (!nextScene) return;
      drag = {
        pointerId: event.pointerId,
        boundary: 'dwell-enter',
        sceneIndex,
        firstSceneId: scene.sceneId,
        secondSceneId: nextScene.sceneId,
        startClientX: event.clientX,
        trackWidth: bounds.width,
        startBoundaryPercent: scene.dwellEndPercent,
        minBoundaryPercent: scene.dwellStartPercent,
        maxBoundaryPercent: nextScene.enterEndPercent - 1,
        firstSegmentStartPercent: scene.dwellStartPercent,
        secondSegmentEndPercent: nextScene.enterEndPercent,
      };
    } else if (boundary === 'enter-dwell' && scene.index > 0) {
      drag = {
        pointerId: event.pointerId,
        boundary: 'enter-dwell',
        sceneIndex,
        firstSceneId: scene.sceneId,
        secondSceneId: scene.sceneId,
        startClientX: event.clientX,
        trackWidth: bounds.width,
        startBoundaryPercent: scene.enterEndPercent,
        minBoundaryPercent: scene.enterStartPercent + 1,
        maxBoundaryPercent: scene.dwellEndPercent,
        firstSegmentStartPercent: scene.enterStartPercent,
        secondSegmentEndPercent: scene.dwellEndPercent,
      };
    }
    if (!drag) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sceneScheduleDragRef.current = drag;
  };

  const moveSceneScheduleDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const drag = sceneScheduleDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const requested = drag.startBoundaryPercent +
      ((event.clientX - drag.startClientX) / drag.trackWidth) * 100;
    const boundary = Math.round(Math.min(drag.maxBoundaryPercent, Math.max(drag.minBoundaryPercent, requested)) * 100) / 100;
    const firstPercent = Math.round((boundary - drag.firstSegmentStartPercent) * 100) / 100;
    const secondPercent = Math.round((drag.secondSegmentEndPercent - boundary) * 100) / 100;

    if (drag.boundary === 'dwell-enter') {
      setSceneTransitionSceneDrafts((current) => ({
        ...current,
        [drag.firstSceneId]: { ...current[drag.firstSceneId], dwellPercent: String(firstPercent) },
        [drag.secondSceneId]: { ...current[drag.secondSceneId], enterDurationPercent: String(secondPercent) },
      }));
    } else {
      setSceneTransitionSceneDrafts((current) => ({
        ...current,
        [drag.firstSceneId]: {
          ...current[drag.firstSceneId],
          enterDurationPercent: String(firstPercent),
          dwellPercent: String(secondPercent),
        },
      }));
    }
  };

  const finishSceneScheduleDrag = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const drag = sceneScheduleDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    sceneScheduleDragRef.current = null;
  };

  const pin = config.pin;
  const pinScope = pin?.scope ?? 'section';
  const pinTargets = pinScope === 'element' ? scrollTargets : rootFrames;
  const [pinOffsetDraft, setPinOffsetDraft] = useState(String(pin?.topPx ?? 0));
  const [offsetDrafts, setOffsetDrafts] = useState({
    start: String(config.start.offsetPx ?? 0),
    end: String(config.end.offsetPx ?? 0),
  });

  useEffect(() => {
    setOffsetDrafts({
      start: String(config.start.offsetPx ?? 0),
      end: String(config.end.offsetPx ?? 0),
    });
  }, [activeClip?.id, config.start.offsetPx, config.end.offsetPx]);

  useEffect(() => {
    setPinOffsetDraft(String(config.pin?.topPx ?? 0));
  }, [activeClip?.id, config.pin?.topPx]);

  useEffect(() => {
    setScrollTargetNodeId((current) =>
      scrollTargets.some((node) => node.id === current)
        ? current
        : (preferredScrollTargetId ?? scrollTargets[0]?.id ?? ''),
    );
  }, [activeClip?.id, preferredScrollTargetId, scrollTargets]);

  if (!activeClip) return null;

  const updateConfig = (
    nextConfig: ScrollTriggerConfig,
    description: string,
    coalesceKey?: string,
  ) => {
    onUpdateClip({ ...activeClip, scrollTrigger: nextConfig }, description, coalesceKey);
  };

  const updateBoundary = (
    boundaryName: BoundaryName,
    patch: Partial<ScrollTriggerBoundary>,
    description: string,
  ) => {
    updateConfig(
      { ...config, [boundaryName]: { ...config[boundaryName], ...patch } },
      description,
      `scroll-${boundaryName}-${Object.keys(patch).join('-')}`,
    );
  };

  const handleOffsetChange = (boundaryName: BoundaryName, rawValue: string) => {
    setOffsetDrafts((current) => ({ ...current, [boundaryName]: rawValue }));
  };

  const commitOffset = (boundaryName: BoundaryName) => {
    const raw = offsetDrafts[boundaryName].trim().replace(',', '.');
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed)) {
      setOffsetDrafts((current) => ({
        ...current,
        [boundaryName]: String(config[boundaryName].offsetPx ?? 0),
      }));
      return;
    }
    updateBoundary(boundaryName, { offsetPx: parsed }, `Set scroll ${boundaryName} offset`);
  };

  const togglePin = (enabled: boolean) => {
    if (!enabled) {
      if (pin) updateConfig({ ...config, pin: { ...pin, enabled: false } }, 'Disable scroll pin');
      return;
    }
    const scope = pin?.scope ?? 'section';
    const allowedTargets = scope === 'element' ? scrollTargets : rootFrames;
    const preferredTarget = scope === 'element'
      ? (preferredScrollTargetId ?? scrollTargets[0]?.id)
      : (rootFrames.find((node) => node.id === config.triggerNodeId)?.id ?? rootFrames[0]?.id);
    const targetNodeId = allowedTargets.some((node) => node.id === pin?.targetNodeId)
      ? pin?.targetNodeId
      : preferredTarget;
    if (!targetNodeId) return;
    const nextPin: ScrollPinConfig = {
      enabled: true,
      scope,
      targetNodeId,
      topPx: pin?.topPx ?? 0,
      zIndex: pin?.zIndex ?? 1000,
      releaseSpacing: scope === 'element' ? false : pin?.releaseSpacing !== false,
    };
    updateConfig({
      ...config,
      axis: 'vertical',
      triggerNodeId: config.triggerNodeId ?? targetNodeId,
      start: { ...config.start, triggerEdge: 'start', viewportEdge: 'start' },
      end: { ...config.end, triggerEdge: 'end', viewportEdge: 'start' },
      pin: nextPin,
    }, scope === 'element' ? 'Enable individual element pin' : 'Enable pinned scene');
  };

  const updatePin = (patch: Partial<ScrollPinConfig>, description: string) => {
    if (pin) updateConfig({ ...config, pin: { ...pin, ...patch } }, description, 'scroll-pin-settings');
  };

  const changePinScope = (scope: 'section' | 'element') => {
    if (!pin) return;
    const allowedTargets = scope === 'element' ? scrollTargets : rootFrames;
    const preferredTarget = scope === 'element'
      ? (preferredScrollTargetId ?? scrollTargets[0]?.id)
      : (rootFrames.find((node) => node.id === config.triggerNodeId)?.id ?? rootFrames[0]?.id);
    const targetNodeId = allowedTargets.some((node) => node.id === pin.targetNodeId)
      ? pin.targetNodeId
      : preferredTarget;
    if (!targetNodeId) return;
    updatePin({
      scope,
      targetNodeId,
      releaseSpacing: scope === 'element' ? false : pin.releaseSpacing !== false,
    }, scope === 'element' ? 'Pin individual Canvas object' : 'Pin root Frame/Section');
  };

  const commitPinOffset = () => {
    const raw = pinOffsetDraft.trim().replace(',', '.');
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed)) {
      setPinOffsetDraft(String(pin?.topPx ?? 0));
      return;
    }
    updatePin({ topPx: parsed }, 'Set pinned scene top offset');
  };

  const changeTrigger = (triggerNodeId: string) => {
    const nextConfig = { ...config };
    delete nextConfig.triggerNodeId;
    updateConfig(
      triggerNodeId ? { ...config, triggerNodeId } : nextConfig,
      triggerNodeId ? 'Set scroll trigger element' : 'Use full page as scroll trigger',
    );
  };

  const changeScrollContainer = (scrollContainerNodeId: string) => {
    const nextConfig = { ...config };
    delete nextConfig.scrollContainerNodeId;
    if (scrollContainerNodeId) {
      nextConfig.scrollContainerNodeId = scrollContainerNodeId;
      const triggerId = nextConfig.triggerNodeId;
      if (triggerId) {
        let current: DesignNode | undefined = nodesById.get(triggerId);
        const visited = new Set<string>();
        let inside = false;
        while (current && !visited.has(current.id)) {
          if (current.id === scrollContainerNodeId) {
            inside = true;
            break;
          }
          visited.add(current.id);
          current = current.parentId ? nodesById.get(current.parentId) : undefined;
        }
        if (!inside) delete nextConfig.triggerNodeId;
      }
    }
    updateConfig(
      nextConfig,
      scrollContainerNodeId ? 'Use nested Frame scroll container' : 'Use document scroll container',
    );
  };

  const buildHorizontalScene = () => {
    if (!sceneTransitionTimingOptions || !sceneTransitionSchedule.ok) {
      setSceneTransitionFeedback('reason' in sceneTransitionSchedule ? sceneTransitionSchedule.reason : 'Jadwal scene belum valid.');
      return;
    }
    const result = buildHorizontalSceneTransitionClip(
      activeClip,
      nodes,
      sceneRailNodeId,
      sceneTransitionTimingOptions,
    );
    if (!result.ok) {
      setSceneTransitionFeedback(result.reason);
      return;
    }
    onUpdateClip(
      result.clip,
      result.updatedExisting ? 'Update multi-scene scroll journey' : 'Create multi-scene scroll journey',
      'scroll-scene-horizontal',
    );
    setSceneTransitionFeedback(
      `${result.updatedExisting ? 'Updated' : 'Created'} ${result.sceneCount} scenes · ${result.transitionCount} transitions · ${sceneTransitionSchedule.totalDwellPercent}% total dwell · ${result.travelDistancePx}px travel.`,
    );
  };

  const buildObjectScrollMotion = () => {
    const target = scrollTargets.find((node) => node.id === scrollTargetNodeId);
    if (!target) {
      setScrollMotionFeedback('Pilih objek Canvas yang akan dianimasikan.');
      return;
    }
    const parseDecimal = (raw: string) => {
      const value = Number(raw.trim().replace(',', '.'));
      return raw.trim() && Number.isFinite(value) ? value : null;
    };
    const distancePx = parseDecimal(scrollDistanceDraft);
    const finalScale = parseDecimal(scrollScaleDraft);
    const holdPercent = parseDecimal(scrollHoldDraft);
    if (distancePx === null || finalScale === null || holdPercent === null) {
      setScrollMotionFeedback('Isi jarak, skala akhir, dan titik berhenti dengan angka yang valid.');
      return;
    }
    const result = buildScrollMotionPreset(activeClip, target, config, {
      preset: scrollPreset,
      direction: scrollDirection,
      distancePx,
      finalScale,
      holdPercent,
    });
    if (!result.ok) {
      setScrollMotionFeedback(result.reason);
      return;
    }
    onUpdateClip(
      result.clip,
      scrollPreset === 'move-hold-zoom' ? 'Create scroll move-hold-zoom choreography' : 'Create scroll parallax motion',
      'scroll-object-choreography',
    );
    setScrollMotionFeedback(
      scrollPreset === 'move-hold-zoom'
        ? `Created ${scrollDirection} movement · hold at ${Math.round((result.holdAtMs ?? 0) / activeClip.durationMs * 100)}% · scale to ${finalScale}×.`
        : `Created ${scrollDirection} parallax · ${distancePx}px travel.`,
    );
  };

  const buildMultiObjectChoreography = () => {
    const parseDecimal = (raw: string) => {
      const value = Number(raw.trim().replace(',', '.'));
      return raw.trim() && Number.isFinite(value) ? value : null;
    };
    const parsed = {
      distancePx: parseDecimal(multiScrollDistanceDraft),
      staggerPercent: parseDecimal(multiScrollStaggerDraft),
      moveDurationPercent: parseDecimal(multiScrollMoveDraft),
      holdDurationPercent: parseDecimal(multiScrollHoldDraft),
      zoomDurationPercent: parseDecimal(multiScrollZoomDraft),
      fadeDurationPercent: parseDecimal(multiScrollFadeDraft),
      finalScale: parseDecimal(multiScrollScaleDraft),
      finalOpacity: parseDecimal(multiScrollOpacityDraft),
    };
    if (Object.values(parsed).some((value) => value === null)) {
      setMultiScrollFeedback('Isi seluruh parameter dengan angka yang valid.');
      return;
    }
    const perObject: Record<string, MultiObjectScrollChoreographyObjectOptions> = {};
    const parseOverride = (raw: string | undefined) => {
      if (raw === undefined || !raw.trim()) return undefined;
      return parseDecimal(raw) ?? Number.NaN;
    };
    for (const node of selectedChoreographyTargets) {
      const draft = multiScrollObjectDrafts[node.id];
      if (!draft) continue;
      perObject[node.id] = {
        ...(draft.delayPercent !== undefined ? { delayPercent: parseOverride(draft.delayPercent) } : {}),
        ...(draft.moveDurationPercent !== undefined ? { moveDurationPercent: parseOverride(draft.moveDurationPercent) } : {}),
        ...(draft.holdDurationPercent !== undefined ? { holdDurationPercent: parseOverride(draft.holdDurationPercent) } : {}),
        ...(draft.zoomDurationPercent !== undefined ? { zoomDurationPercent: parseOverride(draft.zoomDurationPercent) } : {}),
        ...(draft.fadeDurationPercent !== undefined ? { fadeDurationPercent: parseOverride(draft.fadeDurationPercent) } : {}),
        ...(draft.phaseStartPercent ? {
          phaseStartPercent: Object.fromEntries(
            Object.entries(draft.phaseStartPercent).map(([phase, raw]) => [phase, parseOverride(raw)]),
          ) as MultiObjectScrollChoreographyObjectOptions['phaseStartPercent'],
        } : {}),
        ...(draft.moveEasing ? { moveEasing: draft.moveEasing } : {}),
        ...(draft.zoomEasing ? { zoomEasing: draft.zoomEasing } : {}),
        ...(draft.fadeEasing ? { fadeEasing: draft.fadeEasing } : {}),
      };
    }
    const result = buildMultiObjectScrollChoreography(
      activeClip,
      nodes,
      selectedChoreographyTargets.map((node) => node.id),
      config,
      {
        direction: multiScrollDirection,
        distancePx: parsed.distancePx!,
        staggerPercent: parsed.staggerPercent!,
        moveDurationPercent: parsed.moveDurationPercent!,
        holdDurationPercent: parsed.holdDurationPercent!,
        zoomDurationPercent: parsed.zoomDurationPercent!,
        fadeDurationPercent: parsed.fadeDurationPercent!,
        finalScale: parsed.finalScale!,
        finalOpacity: parsed.finalOpacity!,
        perObject,
      },
    );
    if (!result.ok) {
      setMultiScrollFeedback(result.reason);
      return;
    }
    onUpdateClip(result.clip, 'Create multi-object scroll choreography', 'scroll-multi-object-choreography');
    setMultiScrollFeedback(
      `Created ${result.targetNodeIds.length} objects · ${result.trackCount} tracks · selection-order stagger · ends at ${result.lastEndPercent}%.`,
    );
  };

  const renderBoundary = (name: BoundaryName, title: string, disabled = false) => {
    const boundary = config[name];
    const label = name === 'start' ? 'Start' : 'End';
    return (
      <div class="mt-scroll-boundary" data-testid={`scroll-${name}-boundary`}>
        <span class="mt-scroll-boundary-title">{title}</span>
        <label class="mt-scroll-field">
          <span>Trigger edge</span>
          <select
            aria-label={`${label} trigger edge`}
            value={boundary.triggerEdge}
            disabled={disabled}
            onChange={(event) => updateBoundary(
              name,
              { triggerEdge: event.currentTarget.value as ScrollEdge },
              `Change scroll ${name} trigger edge`,
            )}
          >
            <option value="start">Start</option>
            <option value="center">Center</option>
            <option value="end">End</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Viewport edge</span>
          <select
            aria-label={`${label} viewport edge`}
            value={boundary.viewportEdge}
            disabled={disabled}
            onChange={(event) => updateBoundary(
              name,
              { viewportEdge: event.currentTarget.value as ScrollEdge },
              `Change scroll ${name} viewport edge`,
            )}
          >
            <option value="start">Start</option>
            <option value="center">Center</option>
            <option value="end">End</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Offset (px)</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${label} scroll offset`}
            value={offsetDrafts[name]}
            disabled={disabled}
            onInput={(event) => handleOffsetChange(name, event.currentTarget.value)}
            onBlur={() => commitOffset(name)}
          />
        </label>
      </div>
    );
  };

  return (
    <section class="mt-scroll-settings" data-testid="motion-scroll-settings" aria-label="Scroll trigger settings">
      <div class="mt-scroll-settings-head">
        <div class="mt-scroll-settings-title">Scroll-linked Motion</div>
        <button type="button" class="mt-scroll-close" aria-label="Close scroll settings" onClick={onClose}>✕</button>
      </div>
      <div class="mt-scroll-settings-grid">
        <label class="mt-scroll-enabled">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => updateConfig(
              { ...config, enabled: event.currentTarget.checked },
              event.currentTarget.checked ? 'Enable scroll-linked clip' : 'Disable scroll-linked clip',
            )}
            data-testid="scroll-trigger-enabled"
          />
          Drive clip with scroll
        </label>
        <label class="mt-scroll-field">
          <span>Scroll axis</span>
          <select
            aria-label="Scroll axis"
            value={config.axis}
            onChange={(event) => updateConfig(
              { ...config, axis: event.currentTarget.value as ScrollTriggerConfig['axis'] },
              'Change scroll axis',
            )}
          >
            <option value="vertical">Vertical scroll</option>
            <option value="horizontal">Horizontal scroll</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Trigger element</span>
          <select
            aria-label="Scroll trigger element"
            value={config.triggerNodeId ?? ''}
            onChange={(event) => changeTrigger(event.currentTarget.value)}
          >
            <option value="">Entire page</option>
            {scrollTriggerTargets.map((node) => (
              <option key={node.id} value={node.id}>{node.name} · {node.type}</option>
            ))}
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Scroll container</span>
          <select
            aria-label="Scroll container"
            value={config.scrollContainerNodeId ?? ''}
            disabled={Boolean(pin?.enabled || config.sceneTransition)}
            onChange={(event) => changeScrollContainer(event.currentTarget.value)}
            data-testid="scroll-container"
          >
            <option value="">Document / page</option>
            {scrollContainers.map((node) => {
              const overflow = node.layout?.overflow;
              const supportsAxis = config.axis === 'vertical'
                ? overflow === 'scroll' || overflow === 'scroll-y' || overflow === 'auto'
                : overflow === 'scroll' || overflow === 'scroll-x' || overflow === 'auto';
              const requiredOverflow = config.axis === 'vertical' ? 'Scroll Y' : 'Scroll X';
              return (
                <option key={node.id} value={node.id} disabled={!supportsAxis}>
                  {node.name} · Frame{supportsAxis ? '' : ` · set ${requiredOverflow}`}
                </option>
              );
            })}
          </select>
        </label>
        <p class="mt-scroll-hint">
          Set the Frame's Layout Overflow to Scroll / Scroll Y (or Scroll X for horizontal). The trigger must be inside that Frame. Pinning and horizontal scene rails currently use the document scroller.
        </p>
        <label class="mt-scroll-enabled">
          <input
            type="checkbox"
            checked={Boolean(pin?.enabled)}
            disabled={Boolean(config.scrollContainerNodeId) || (pinScope === 'element' ? scrollTargets.length : rootFrames.length) === 0}
            onChange={(event) => togglePin(event.currentTarget.checked)}
            data-testid="scroll-pin-enabled"
          />
          Pin an element or section
        </label>
        {pin?.enabled && (
          <>
            <label class="mt-scroll-field">
              <span>Pin behavior</span>
              <select
                aria-label="Pin behavior"
                value={pinScope}
                onChange={(event) => changePinScope(event.currentTarget.value as 'section' | 'element')}
                data-testid="scroll-pin-scope"
              >
                <option value="section">Pin Frame / Section</option>
                <option value="element">Pin individual object</option>
              </select>
            </label>
            <label class="mt-scroll-field">
              <span>{pinScope === 'element' ? 'Object to pin' : 'Frame to pin'}</span>
              <select
                aria-label={pinScope === 'element' ? 'Pinned object' : 'Pinned Frame/Section'}
                value={pin.targetNodeId}
                onChange={(event) => updatePin({ targetNodeId: event.currentTarget.value }, 'Change pinned target')}
                data-testid="scroll-pin-target"
              >
                {pinTargets.map((node) => <option key={node.id} value={node.id}>{node.name} · {node.type}</option>)}
              </select>
            </label>
            <label class="mt-scroll-field">
              <span>Pin top (px)</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Pinned scene top offset"
                value={pinOffsetDraft}
                onInput={(event) => setPinOffsetDraft(event.currentTarget.value)}
                onBlur={commitPinOffset}
                data-testid="scroll-pin-top"
              />
            </label>
            {pinScope === 'section' && (
              <label class="mt-scroll-enabled">
                <input
                  type="checkbox"
                  checked={pin.releaseSpacing !== false}
                  onChange={(event) => updatePin({ releaseSpacing: event.currentTarget.checked }, 'Toggle pin release spacing')}
                  data-testid="scroll-pin-release-spacing"
                />
                Add release spacing
              </label>
            )}
            {pinScope === 'element' && (
              <p class="mt-scroll-help">
                The selected object stays fixed while its trigger is active. On release it continues from the release edge without adding extra page height.
              </p>
            )}
          </>
        )}
        <p class="mt-scroll-help">
          {pinScope === 'element'
            ? 'Individual element pin holds one visible Canvas object at the viewport edge while the selected trigger range is active.'
            : 'Section pin holds a root Frame/Section. Release spacing preserves the scroll distance so the next scene can enter naturally.'}
        </p>
      </div>
      <div class="mt-scroll-scene-tools" data-testid="scroll-object-choreography-tools">
        <div class="mt-scroll-scene-tools-title">Object choreography</div>
        <label class="mt-scroll-field">
          <span>Target object</span>
          <select
            aria-label="Scroll motion target object"
            value={scrollTargetNodeId}
            onChange={(event) => {
              setScrollTargetNodeId(event.currentTarget.value);
              setScrollMotionFeedback('');
            }}
            data-testid="scroll-motion-target"
          >
            <option value="">Choose an object</option>
            {scrollTargets.map((node) => (
              <option key={node.id} value={node.id}>{node.name} · {node.type}</option>
            ))}
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Effect preset</span>
          <select
            aria-label="Scroll motion effect preset"
            value={scrollPreset}
            onChange={(event) => {
              setScrollPreset(event.currentTarget.value as ScrollMotionPreset);
              setScrollMotionFeedback('');
            }}
            data-testid="scroll-motion-preset"
          >
            <option value="parallax">Parallax movement</option>
            <option value="move-hold-zoom">Move → hold → zoom</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Direction</span>
          <select
            aria-label="Scroll motion direction"
            value={scrollDirection}
            onChange={(event) => setScrollDirection(event.currentTarget.value as ScrollMotionDirection)}
            data-testid="scroll-motion-direction"
          >
            <option value="up">Up</option>
            <option value="down">Down</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Travel (px)</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Scroll motion travel distance"
            value={scrollDistanceDraft}
            onInput={(event) => setScrollDistanceDraft(event.currentTarget.value)}
            data-testid="scroll-motion-distance"
          />
        </label>
        {scrollPreset === 'move-hold-zoom' && (
          <>
            <label class="mt-scroll-field">
              <span>Hold at (%)</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Scroll motion hold percentage"
                value={scrollHoldDraft}
                onInput={(event) => setScrollHoldDraft(event.currentTarget.value)}
                data-testid="scroll-motion-hold"
              />
            </label>
            <label class="mt-scroll-field">
              <span>Final scale (×)</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Scroll motion final scale"
                value={scrollScaleDraft}
                onInput={(event) => setScrollScaleDraft(event.currentTarget.value)}
                data-testid="scroll-motion-scale"
              />
            </label>
          </>
        )}
        <button
          type="button"
          class="mt-scroll-action"
          onClick={buildObjectScrollMotion}
          disabled={!scrollTargetNodeId}
          data-testid="scroll-motion-build"
        >
          Create object scroll effect
        </button>
        <p class="mt-scroll-help">
          Creates editable native Motion tracks. Move → hold → zoom keeps the object at its destination, then scales it during the final part of the same scroll range. Combine it with a pinned root Frame for a scene that stays in view.
        </p>
        {scrollMotionFeedback && (
          <p class="mt-scroll-scene-feedback" role="status">{scrollMotionFeedback}</p>
        )}
      </div>
      <div class="mt-scroll-scene-tools mt-scroll-multi-tools" data-testid="scroll-multi-object-choreography-tools">
        <div class="mt-scroll-scene-tools-title">Multi-object choreography</div>
        <p class="mt-scroll-help mt-scroll-multi-selection">
          Uses the current Canvas selection in selection order. Select at least two objects; each one starts after the previous object by the stagger interval.
          <strong>{selectedChoreographyTargets.length} selected</strong>
        </p>
        <label class="mt-scroll-field">
          <span>Direction</span>
          <select
            aria-label="Multi-object choreography direction"
            value={multiScrollDirection}
            onChange={(event) => setMultiScrollDirection(event.currentTarget.value as ScrollMotionDirection)}
            data-testid="scroll-multi-direction"
          >
            <option value="up">Up</option>
            <option value="down">Down</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Travel (px)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object travel distance" value={multiScrollDistanceDraft}
            onInput={(event) => setMultiScrollDistanceDraft(event.currentTarget.value)} data-testid="scroll-multi-distance" />
        </label>
        <label class="mt-scroll-field">
          <span>Stagger / object (%)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object stagger percent" value={multiScrollStaggerDraft}
            onInput={(event) => setMultiScrollStaggerDraft(event.currentTarget.value)} data-testid="scroll-multi-stagger" />
        </label>
        <label class="mt-scroll-field">
          <span>Move (%)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object move duration percent" value={multiScrollMoveDraft}
            onInput={(event) => setMultiScrollMoveDraft(event.currentTarget.value)} data-testid="scroll-multi-move" />
        </label>
        <label class="mt-scroll-field">
          <span>Hold (%)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object hold duration percent" value={multiScrollHoldDraft}
            onInput={(event) => setMultiScrollHoldDraft(event.currentTarget.value)} data-testid="scroll-multi-hold" />
        </label>
        <label class="mt-scroll-field">
          <span>Zoom (%)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object zoom duration percent" value={multiScrollZoomDraft}
            onInput={(event) => setMultiScrollZoomDraft(event.currentTarget.value)} data-testid="scroll-multi-zoom" />
        </label>
        <label class="mt-scroll-field">
          <span>Fade (%)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object fade duration percent" value={multiScrollFadeDraft}
            onInput={(event) => setMultiScrollFadeDraft(event.currentTarget.value)} data-testid="scroll-multi-fade" />
        </label>
        <label class="mt-scroll-field">
          <span>Final scale (×)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object final scale" value={multiScrollScaleDraft}
            onInput={(event) => setMultiScrollScaleDraft(event.currentTarget.value)} data-testid="scroll-multi-scale" />
        </label>
        <label class="mt-scroll-field">
          <span>Final opacity (0–1)</span>
          <input type="text" inputMode="decimal" aria-label="Multi-object final opacity" value={multiScrollOpacityDraft}
            onInput={(event) => setMultiScrollOpacityDraft(event.currentTarget.value)} data-testid="scroll-multi-opacity" />
        </label>
        <div class="mt-scroll-preview" data-testid="scroll-multi-preview" aria-label="Multi-object choreography timeline preview">
          <div class="mt-scroll-preview-heading">
            <span>Phase timeline preview</span>
            <span>{multiScrollPreview.valid ? `0–${multiScrollPreview.scaleEnd}%` : 'Waiting for valid phase values'}</span>
          </div>
          <p class="mt-scroll-preview-hint">Drag a phase block to move it with following phases (ripple); drag its right edge to resize. Arrow keys adjust focused handles by 1% (Shift: 5%). Durations stay intact when moving blocks.</p>
          {multiScrollPreview.valid && multiScrollPreview.rows.length > 0 ? (
            <div class="mt-scroll-preview-scroll">
              <div class="mt-scroll-preview-content" data-testid="scroll-multi-preview-content" style={{ width: `${multiScrollPreview.scaleEnd}%` }}>
                <div class="mt-scroll-preview-ruler-row">
                  <span class="mt-scroll-preview-object-label">Object / order</span>
                  <div class="mt-scroll-preview-ruler">
                    {multiScrollPreviewTicks.map((tick) => (
                      <span
                        key={tick}
                        class={tick === 100 ? 'is-clip-end' : ''}
                        style={{ left: `${tick / multiScrollPreview.scaleEnd * 100}%` }}
                      >
                        {tick}%
                      </span>
                    ))}
                  </div>
                </div>
                {multiScrollPreview.rows.map((row) => {
                  const draft = multiScrollObjectDrafts[row.id] ?? {};
                  const phaseDuration = (name: ScrollPreviewPhaseName) =>
                    String(row.phases.find((phase) => phase.name === name)?.duration ?? 0);
                  return (
                    <div class="mt-scroll-preview-object" key={row.id}>
                      <div class="mt-scroll-preview-row" data-preview-object={row.id}>
                        <span class="mt-scroll-preview-object-label" title={row.name}>
                          <strong>{row.index + 1}.</strong> {row.name}
                        </span>
                        <div
                          class="mt-scroll-preview-track"
                          data-testid={`scroll-multi-track-${row.id}`}
                          data-scroll-object-track={row.id}
                          onPointerDown={handleMultiScrollPointerDown}
                          onPointerMove={handleMultiScrollPointerMove}
                          onPointerUp={finishMultiScrollPointerDrag}
                          onPointerCancel={finishMultiScrollPointerDrag}
                        >
                          <span
                            class="mt-scroll-preview-clip-end"
                            style={{ left: `${100 / multiScrollPreview.scaleEnd * 100}%` }}
                            aria-label="Clip end at 100 percent"
                          />
                          {row.phases.map((phase) => phase.duration > 0 ? (
                            <span
                              key={phase.name}
                              class={`mt-scroll-preview-phase is-${phase.name}`}
                              data-preview-phase={phase.name}
                              data-preview-easing={phase.easing}
                              data-scroll-phase-body={phase.name}
                              title={`${phase.label}: ${phase.start}%–${phase.start + phase.duration}% · ${phase.easing}`}
                              style={{
                                left: `${phase.start / multiScrollPreview.scaleEnd * 100}%`,
                                width: `${phase.duration / multiScrollPreview.scaleEnd * 100}%`,
                              }}
                            >
                              {phase.name === 'move' && (
                                <button
                                  type="button"
                                  class="mt-scroll-phase-handle is-start"
                                  data-scroll-drag-handle
                                  data-scroll-drag-edge="start"
                                  data-scroll-drag-phase="move"
                                  data-testid={`scroll-multi-object-${row.id}-move-start`}
                                  aria-label={`Drag ${row.name} delay`}
                                  title="Drag to change object delay · Arrow keys adjust by 1% (Shift: 5%)"
                                  onKeyDown={(event) => {
                                    const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
                                    if (delta) {
                                      event.preventDefault();
                                      nudgeTimelineBoundary(row, 'start', 'move', delta * (event.shiftKey ? 5 : 1));
                                    }
                                  }}
                                />
                              )}
                              <button
                                type="button"
                                class="mt-scroll-phase-handle is-end"
                                data-scroll-drag-handle
                                data-scroll-drag-edge="end"
                                data-scroll-drag-phase={phase.name}
                                data-testid={`scroll-multi-object-${row.id}-${phase.name}-end`}
                                aria-label={`Resize ${row.name} ${phase.label} phase`}
                                title={`Drag to resize ${phase.label} · Arrow keys adjust by 1% (Shift: 5%)`}
                                onKeyDown={(event) => {
                                  const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
                                  if (delta) {
                                    event.preventDefault();
                                    nudgeTimelineBoundary(row, 'end', phase.name, delta * (event.shiftKey ? 5 : 1));
                                  }
                                }}
                              />
                              {phase.label}
                            </span>
                          ) : null)}
                        </div>
                      </div>
                      <details class="mt-scroll-object-editor" data-testid={`scroll-multi-object-editor-${row.id}`}>
                        <summary>
                          <span>Object {row.index + 1} · {row.name}</span>
                          <span>Edit timing &amp; easing</span>
                        </summary>
                        <div class="mt-scroll-object-editor-grid">
                          <label class="mt-scroll-field">
                            <span>Delay (%)</span>
                            <input type="text" inputMode="decimal" value={draft.delayPercent ?? String(row.delayPercent)}
                              aria-label={`${row.name} delay percent`}
                              data-testid={`scroll-multi-object-${row.id}-delay`}
                              onInput={(event) => updateMultiScrollObjectDraft(row.id, 'delayPercent', event.currentTarget.value)} />
                          </label>
                          <label class="mt-scroll-field">
                            <span>Move (%)</span>
                            <input type="text" inputMode="decimal" value={draft.moveDurationPercent ?? phaseDuration('move')}
                              aria-label={`${row.name} move duration`}
                              data-testid={`scroll-multi-object-${row.id}-move`}
                              onInput={(event) => updateMultiScrollObjectDraft(row.id, 'moveDurationPercent', event.currentTarget.value)} />
                          </label>
                          <label class="mt-scroll-field">
                            <span>Hold (%)</span>
                            <input type="text" inputMode="decimal" value={draft.holdDurationPercent ?? phaseDuration('hold')}
                              aria-label={`${row.name} hold duration`}
                              data-testid={`scroll-multi-object-${row.id}-hold`}
                              onInput={(event) => updateMultiScrollObjectDraft(row.id, 'holdDurationPercent', event.currentTarget.value)} />
                          </label>
                          <label class="mt-scroll-field">
                            <span>Zoom (%)</span>
                            <input type="text" inputMode="decimal" value={draft.zoomDurationPercent ?? phaseDuration('zoom')}
                              aria-label={`${row.name} zoom duration`}
                              data-testid={`scroll-multi-object-${row.id}-zoom`}
                              onInput={(event) => updateMultiScrollObjectDraft(row.id, 'zoomDurationPercent', event.currentTarget.value)} />
                          </label>
                          <label class="mt-scroll-field">
                            <span>Fade (%)</span>
                            <input type="text" inputMode="decimal" value={draft.fadeDurationPercent ?? phaseDuration('fade')}
                              aria-label={`${row.name} fade duration`}
                              data-testid={`scroll-multi-object-${row.id}-fade`}
                              onInput={(event) => updateMultiScrollObjectDraft(row.id, 'fadeDurationPercent', event.currentTarget.value)} />
                          </label>
                          {([
                            ['moveEasing', 'Move easing'],
                            ['zoomEasing', 'Zoom easing'],
                            ['fadeEasing', 'Fade easing'],
                          ] as Array<[ 'moveEasing' | 'zoomEasing' | 'fadeEasing', string ]>).map(([key, label]) => (
                            <label class="mt-scroll-field" key={key}>
                              <span>{label}</span>
                              <select
                                value={draft[key] ?? 'linear'}
                                aria-label={`${row.name} ${label.toLowerCase()}`}
                                data-testid={`scroll-multi-object-${row.id}-${key}`}
                                onChange={(event) => updateMultiScrollObjectDraft(row.id, key, event.currentTarget.value)}
                              >
                                {MULTI_SCROLL_EASING_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                              </select>
                            </label>
                          ))}
                          <button type="button" class="mt-scroll-object-reset"
                            data-testid={`scroll-multi-object-${row.id}-reset`}
                            onClick={() => resetMultiScrollObjectDraft(row.id)}>
                            Reset to global
                          </button>
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p class="mt-scroll-preview-empty">
              {multiScrollPreview.valid
                ? 'Pilih minimal dua objek untuk melihat urutan choreography.'
                : 'Isi Move, Hold, Zoom, Fade, dan Stagger dengan angka valid untuk melihat preview.'}
            </p>
          )}
          {selectedChoreographyTargets.length > 12 && (
            <p class="mt-scroll-preview-empty">Preview menampilkan 12 objek pertama. Batas pembuatan choreography adalah 12 objek per clip.</p>
          )}
        </div>
        <button type="button" class="mt-scroll-action" onClick={buildMultiObjectChoreography}
          disabled={selectedChoreographyTargets.length < 2} data-testid="scroll-multi-build">
          Create multi-object choreography
        </button>
        <p class="mt-scroll-help">
          Each object moves, holds, zooms, then fades. Stagger sets the delay between objects. All tracks are created inside this clip and remain editable in Motion Timeline.
        </p>
        {multiScrollFeedback && <p class="mt-scroll-scene-feedback" role="status">{multiScrollFeedback}</p>}
      </div>
      <div class="mt-scroll-scene-tools" data-testid="scroll-scene-transition-tools">
        <div class="mt-scroll-scene-tools-title">Scene transition</div>
        <label class="mt-scroll-field">
          <span>Horizontal scene rail</span>
          <select
            aria-label="Horizontal scene rail"
            value={sceneRailNodeId}
            onChange={(event) => {
              setSceneRailNodeId(event.currentTarget.value);
              setSceneTransitionFeedback('');
            }}
            data-testid="scroll-scene-rail"
          >
            <option value="">Choose a rail</option>
            {horizontalRails.map((rail) => {
              const parent = nodesById.get(rail.parentId ?? '');
              const count = nodes.filter((node) => node.parentId === rail.id && node.type === 'frame' && node.onCanvas !== false).length;
              return <option key={rail.id} value={rail.id}>{parent?.name ?? 'Viewport'} · {rail.name} · {count} scenes</option>;
            })}
          </select>
        </label>
        <label class="mt-scroll-field">
          <span>Default Enter duration (%)</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Scene travel duration percent"
            value={sceneTransitionTravelDraft}
            onInput={(event) => setSceneTransitionTravelDraft(event.currentTarget.value)}
            data-testid="scroll-scene-travel"
          />
        </label>
        <div class="mt-scroll-scene-schedule" data-testid="scroll-scene-schedule">
          <div class="mt-scroll-scene-schedule-heading">
            <span>Scene sequence · {sceneRailScenes.length} scenes</span>
            <span>{sceneTransitionSchedule.ok ? '100% scheduled' : 'Schedule needs attention'}</span>
          </div>
          {sceneTransitionSchedule.ok ? (
            <>
              <div
                class="mt-scroll-scene-schedule-track"
                role="group"
                aria-label="Scene dwell and transition schedule from 0 to 100 percent. Drag the boundary handles to resize adjacent phases."
                onPointerDown={beginSceneScheduleDrag}
                onPointerMove={moveSceneScheduleDrag}
                onPointerUp={finishSceneScheduleDrag}
                onPointerCancel={finishSceneScheduleDrag}
                data-testid="scroll-scene-schedule-track"
              >
                {sceneTransitionSchedule.scenes.flatMap((scene) => [
                  ...(scene.index > 0 ? [(
                    <span
                      key={`transition-${scene.sceneId}`}
                      class="mt-scroll-scene-schedule-segment is-transition"
                      data-scene-schedule-segment="transition"
                      data-scene-id={scene.sceneId}
                      title={`Enter ${sceneRailScenes[scene.index]?.name}: ${scene.enterDurationPercent}% · ${String(scene.enterEasing)}`}
                      style={{
                        left: `${scene.enterStartPercent}%`,
                        width: `${scene.enterDurationPercent}%`,
                      }}
                    />
                  )] : []),
                  (
                    <span
                      key={`dwell-${scene.sceneId}`}
                      class="mt-scroll-scene-schedule-segment is-dwell"
                      data-scene-schedule-segment="dwell"
                      data-scene-id={scene.sceneId}
                      title={`Stay ${sceneRailScenes[scene.index]?.name}: ${scene.dwellPercent}%`}
                      style={{
                        left: `${scene.dwellStartPercent}%`,
                        width: `${scene.dwellPercent}%`,
                      }}
                    />
                  ),
                ])}
                {sceneTransitionSchedule.scenes.flatMap((scene) => [
                  ...(scene.index < sceneTransitionSchedule.scenes.length - 1 ? [(
                    <button
                      key={`boundary-dwell-enter-${scene.sceneId}`}
                      type="button"
                      class="mt-scroll-scene-schedule-handle"
                      data-scene-boundary-type="dwell-enter"
                      data-scene-boundary-index={scene.index}
                      data-testid={`scroll-scene-boundary-dwell-enter-${scene.sceneId}`}
                      aria-label={`Resize ${sceneRailScenes[scene.index]?.name ?? scene.sceneId} dwell and next scene enter duration`}
                      title="Drag to resize dwell and the next scene's enter duration"
                      style={{ left: `${scene.dwellEndPercent}%` }}
                    />
                  )] : []),
                  ...(scene.index > 0 ? [(
                    <button
                      key={`boundary-enter-dwell-${scene.sceneId}`}
                      type="button"
                      class="mt-scroll-scene-schedule-handle"
                      data-scene-boundary-type="enter-dwell"
                      data-scene-boundary-index={scene.index}
                      data-testid={`scroll-scene-boundary-enter-dwell-${scene.sceneId}`}
                      aria-label={`Resize ${sceneRailScenes[scene.index]?.name ?? scene.sceneId} enter duration and dwell`}
                      title="Drag to resize this scene's enter duration and dwell"
                      style={{ left: `${scene.enterEndPercent}%` }}
                    />
                  )] : []),
                ])}
                <span class="mt-scroll-scene-schedule-end" />
              </div>
              <div class="mt-scroll-scene-schedule-ruler">
                {[0, 25, 50, 75, 100].map((tick) => <span key={tick}>{tick}%</span>)}
              </div>
              <div class="mt-scroll-scene-schedule-list">
                {sceneTransitionSchedule.scenes.map((scene) => {
                  const node = sceneRailScenes[scene.index];
                  const draft = sceneTransitionSceneDrafts[scene.sceneId] ?? {};
                  return (
                    <div class="mt-scroll-scene-schedule-row" key={scene.sceneId} data-testid={`scroll-scene-row-${scene.sceneId}`}>
                      <div class="mt-scroll-scene-schedule-name">
                        <strong>{scene.index + 1}. {node?.name ?? scene.sceneId}</strong>
                        <span>{scene.index === 0
                          ? `Start · stay ${scene.dwellPercent}%`
                          : `Enter ${scene.enterDurationPercent}% · stay ${scene.dwellPercent}%`}</span>
                      </div>
                      <label class="mt-scroll-field">
                        <span>Dwell (%) · blank = Auto</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={draft.dwellPercent ?? ''}
                          placeholder={scene.dwellPercent.toFixed(2)}
                          aria-label={`${node?.name ?? scene.sceneId} dwell percent`}
                          data-testid={`scroll-scene-dwell-${scene.sceneId}`}
                          onInput={(event) => updateSceneTransitionDwell(scene.sceneId, event.currentTarget.value)}
                        />
                      </label>
                      {scene.index > 0 ? (
                        <label class="mt-scroll-field">
                          <span>Enter (%) · blank = Default</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={draft.enterDurationPercent ?? ''}
                            placeholder={scene.enterDurationPercent.toFixed(2)}
                            aria-label={`${node?.name ?? scene.sceneId} enter duration percent`}
                            data-testid={`scroll-scene-enter-${scene.sceneId}`}
                            onInput={(event) => updateSceneTransitionEnterDuration(scene.sceneId, event.currentTarget.value)}
                          />
                        </label>
                      ) : (
                        <div class="mt-scroll-scene-schedule-start">Initial scene · no entry transition</div>
                      )}
                      {scene.index > 0 ? (
                        <label class="mt-scroll-field">
                          <span>Enter easing</span>
                          <select
                            value={draft.enterEasing ?? 'linear'}
                            aria-label={`${node?.name ?? scene.sceneId} enter easing`}
                            data-testid={`scroll-scene-easing-${scene.sceneId}`}
                            onChange={(event) => updateSceneTransitionEasing(scene.sceneId, event.currentTarget.value as AnimationEasingPreset)}
                          >
                            {MULTI_SCROLL_EASING_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <div class="mt-scroll-scene-schedule-start">Linear start</div>
                      )}
                      <button
                        type="button"
                        class="mt-scroll-object-reset"
                        disabled={draft.dwellPercent === undefined && draft.enterDurationPercent === undefined}
                        onClick={() => resetSceneTransitionTiming(scene.sceneId)}
                        data-testid={`scroll-scene-auto-${scene.sceneId}`}
                      >
                        Auto
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p class="mt-scroll-preview-empty" role="status">{sceneTransitionSchedule.reason}</p>
          )}
        </div>
        <button
          type="button"
          class="mt-scroll-action"
          onClick={buildHorizontalScene}
          disabled={!sceneRailNodeId || !sceneTransitionSchedule.ok}
          data-testid="scroll-scene-transition-build"
        >
          {activeClip?.scrollTrigger?.sceneTransition?.type === 'horizontal-rail' &&
            activeClip.scrollTrigger.sceneTransition.railNodeId === sceneRailNodeId
            ? 'Update multi-scene scroll journey'
            : 'Create multi-scene scroll journey'}
        </button>
        <p class="mt-scroll-help">
          Pins the root Frame viewport while the rail travels horizontally. Default Enter sets the fallback duration; each scene can override Enter, Dwell, and easing. Drag a boundary on the schedule to resize its two adjacent phases. Existing journeys restore their native timing and Update replaces only the journey's own rail track. The schedule always fills 100% and the pin releases after the final scene.
        </p>
        {sceneTransitionFeedback && (
          <p class="mt-scroll-scene-feedback" role="status">{sceneTransitionFeedback}</p>
        )}
      </div>
      <div class="mt-scroll-boundaries">
        {renderBoundary('start', 'Start when')}
        {renderBoundary('end', 'Finish when', Boolean(config.sceneTransition))}
      </div>
    </section>
  );
}
