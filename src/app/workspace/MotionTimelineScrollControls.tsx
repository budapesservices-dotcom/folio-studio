import { useEffect, useMemo, useState } from 'preact/hooks';
import type {
  AnimationClip,
  DesignNode,
  ScrollEdge,
  ScrollTriggerBoundary,
  ScrollTriggerConfig,
  ScrollPinConfig,
} from '../../core/document/types';
import { buildHorizontalSceneTransitionClip } from '../../engines/animation/scrollSceneTransitions';
import {
  buildMultiObjectScrollChoreography,
  buildScrollMotionPreset,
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
  const [multiScrollFeedback, setMultiScrollFeedback] = useState('');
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
        phases: Array<{ name: ScrollPreviewPhaseName; label: string; start: number; duration: number }>;
      }> };
    }
    const durations = { move: move!, hold: hold!, zoom: zoom!, fade: fade! };
    const targets = selectedChoreographyTargets.slice(0, 12);
    const rows = targets.map((node, index) => {
      const offset = index * stagger!;
      let cursor = offset;
      const phases: Array<{ name: ScrollPreviewPhaseName; label: string; start: number; duration: number }> = [];
      for (const phase of [
        { name: 'move' as const, label: 'Move', duration: durations.move },
        { name: 'hold' as const, label: 'Hold', duration: durations.hold },
        { name: 'zoom' as const, label: 'Zoom', duration: durations.zoom },
        { name: 'fade' as const, label: 'Fade', duration: durations.fade },
      ]) {
        phases.push({ name: phase.name, label: phase.label, start: cursor, duration: phase.duration });
        cursor += phase.duration;
      }
      return { id: node.id, name: node.name || `Object ${index + 1}`, index, phases };
    });
    const scheduleEnd = rows.reduce(
      (max, row) => Math.max(max, ...row.phases.map((phase) => phase.start + phase.duration)),
      0,
    );
    const scaleEnd = Math.max(100, Math.ceil(scheduleEnd / 25) * 25);
    return { valid: true as const, scaleEnd, rows };
  }, [
    selectedChoreographyTargets,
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

  const buildHorizontalScene = () => {
    const result = buildHorizontalSceneTransitionClip(activeClip, nodes, sceneRailNodeId);
    if (!result.ok) {
      setSceneTransitionFeedback(result.reason);
      return;
    }
    onUpdateClip(result.clip, 'Create horizontal scene transition', 'scroll-scene-horizontal');
    setSceneTransitionFeedback(
      `Created ${result.sceneCount} scenes · ${result.travelDistancePx}px horizontal travel.`,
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
            <option value="vertical">Vertical page scroll</option>
            <option value="horizontal">Horizontal page scroll</option>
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
            {nodes.filter((node) => node.onCanvas !== false).map((node) => (
              <option key={node.id} value={node.id}>{node.name} · {node.type}</option>
            ))}
          </select>
        </label>
        <label class="mt-scroll-enabled">
          <input
            type="checkbox"
            checked={Boolean(pin?.enabled)}
            disabled={(pinScope === 'element' ? scrollTargets.length : rootFrames.length) === 0}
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
                {multiScrollPreview.rows.map((row) => (
                  <div class="mt-scroll-preview-row" key={row.id} data-preview-object={row.id}>
                    <span class="mt-scroll-preview-object-label" title={row.name}>
                      <strong>{row.index + 1}.</strong> {row.name}
                    </span>
                    <div class="mt-scroll-preview-track">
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
                          title={`${phase.label}: ${phase.start}%–${phase.start + phase.duration}%`}
                          style={{
                            left: `${phase.start / multiScrollPreview.scaleEnd * 100}%`,
                            width: `${phase.duration / multiScrollPreview.scaleEnd * 100}%`,
                          }}
                        >
                          {phase.label}
                        </span>
                      ) : null)}
                    </div>
                  </div>
                ))}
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
        <button
          type="button"
          class="mt-scroll-action"
          onClick={buildHorizontalScene}
          disabled={!sceneRailNodeId}
          data-testid="scroll-scene-transition-build"
        >
          Build vertical → horizontal transition
        </button>
        <p class="mt-scroll-help">
          Pins the root Frame viewport, measures the rendered rail overflow, then moves the rail horizontally with vertical scroll. The end boundary is calculated automatically. Requires at least two child Frame/Section scenes.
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
