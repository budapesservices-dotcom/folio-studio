import { useEffect, useMemo, useState } from 'preact/hooks';
import type {
  AnimationClip,
  DesignNode,
  ScrollEdge,
  ScrollTriggerBoundary,
  ScrollTriggerConfig,
} from '../../core/document/types';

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

  const changeTrigger = (triggerNodeId: string) => {
    const nextConfig = { ...config };
    delete nextConfig.triggerNodeId;
    updateConfig(
      triggerNodeId ? { ...config, triggerNodeId } : nextConfig,
      triggerNodeId ? 'Set scroll trigger element' : 'Use full page as scroll trigger',
    );
  };

  const renderBoundary = (name: BoundaryName, title: string) => {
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
        <p class="mt-scroll-help">
          The clip follows scroll progress from 0% to 100%. Animate X, Y, Scale, Opacity, Morph or other existing tracks in the Timeline.
        </p>
      </div>
      <div class="mt-scroll-boundaries">
        {renderBoundary('start', 'Start when')}
        {renderBoundary('end', 'Finish when')}
      </div>
    </section>
  );
}
