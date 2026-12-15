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

interface MotionTimelineScrollControlsProps {
  activeClip: AnimationClip | null;
  nodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  onUpdateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
  onClose: () => void;
}

type BoundaryName = 'start' | 'end';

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
      if (pin) updateConfig({ ...config, pin: { ...pin, enabled: false } }, 'Disable pinned scene');
      return;
    }
    const targetNodeId =
      pin?.targetNodeId ??
      rootFrames.find((node) => node.id === config.triggerNodeId)?.id ??
      rootFrames[0]?.id;
    if (!targetNodeId) return;
    const nextPin: ScrollPinConfig = {
      enabled: true,
      targetNodeId,
      topPx: pin?.topPx ?? 0,
      zIndex: pin?.zIndex ?? 1000,
      releaseSpacing: pin?.releaseSpacing !== false,
    };
    updateConfig({
      ...config,
      axis: 'vertical',
      triggerNodeId: config.triggerNodeId ?? targetNodeId,
      start: { ...config.start, triggerEdge: 'start', viewportEdge: 'start' },
      end: { ...config.end, triggerEdge: 'end', viewportEdge: 'start' },
      pin: nextPin,
    }, 'Enable pinned scene');
  };

  const updatePin = (patch: Partial<ScrollPinConfig>, description: string) => {
    if (pin) updateConfig({ ...config, pin: { ...pin, ...patch } }, description, 'scroll-pin-settings');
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
            disabled={rootFrames.length === 0}
            onChange={(event) => togglePin(event.currentTarget.checked)}
            data-testid="scroll-pin-enabled"
          />
          Pin a root Frame/Section
        </label>
        {pin?.enabled && (
          <>
            <label class="mt-scroll-field">
              <span>Frame to pin</span>
              <select
                aria-label="Pinned Frame/Section"
                value={pin.targetNodeId}
                onChange={(event) => updatePin({ targetNodeId: event.currentTarget.value }, 'Change pinned scene target')}
                data-testid="scroll-pin-target"
              >
                {rootFrames.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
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
            <label class="mt-scroll-enabled">
              <input
                type="checkbox"
                checked={pin.releaseSpacing !== false}
                onChange={(event) => updatePin({ releaseSpacing: event.currentTarget.checked }, 'Toggle pin release spacing')}
                data-testid="scroll-pin-release-spacing"
              />
              Add release spacing
            </label>
          </>
        )}
        <p class="mt-scroll-help">
          Pinning holds a root Frame/Section in the viewport during this clip's scroll range. Release spacing adds the same scroll distance to page height so the next scene can enter naturally. Nested Frames are intentionally excluded in this phase.
        </p>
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
