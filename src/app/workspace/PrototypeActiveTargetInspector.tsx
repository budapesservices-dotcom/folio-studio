import type {
  PrototypeActiveTargetBinding,
  PrototypeFollowActiveTargetConfig,
  PrototypeScopeAST,
  PrototypeScopeMutation,
  PrototypeStateDef,
} from '../../core/document/types';

interface NodeOption {
  id: string;
  name: string;
  type: string;
}

interface PrototypeActiveTargetInspectorProps {
  scope: PrototypeScopeAST;
  state: PrototypeStateDef;
  nodes: readonly NodeOption[];
  onMutation: (mutation: PrototypeScopeMutation, description: string) => void;
}

const FOLLOW_AXIS_OPTIONS = [
  { value: 'xy', label: 'XY' },
  { value: 'x', label: 'X Only' },
  { value: 'y', label: 'Y Only' },
] as const;
const ANCHOR_OPTIONS = [
  { value: 'start', label: 'Start' },
  { value: 'center', label: 'Center' },
  { value: 'end', label: 'End' },
] as const;
const SIZE_OPTIONS = [
  { value: 'match', label: 'Match target' },
  { value: 'fixed', label: 'Fixed' },
] as const;

type PresetName = 'pill' | 'underline' | 'side-rail' | 'fixed-notch';

const PRESETS: ReadonlyArray<{ id: PresetName; label: string; values: Partial<PrototypeFollowActiveTargetConfig> }> = [
  {
    id: 'pill',
    label: 'Pill (Match)',
    values: { followAxis: 'xy', widthMode: 'match', heightMode: 'match', matchBorderRadius: true },
  },
  {
    id: 'underline',
    label: 'Underline',
    values: { followAxis: 'x', widthMode: 'match', heightMode: 'fixed', anchorY: 'end' },
  },
  {
    id: 'side-rail',
    label: 'Side Rail',
    values: { followAxis: 'y', widthMode: 'fixed', heightMode: 'match', anchorX: 'start' },
  },
  {
    id: 'fixed-notch',
    label: 'Fixed Notch / Dot',
    values: {
      followAxis: 'x',
      widthMode: 'fixed',
      heightMode: 'fixed',
      anchorX: 'center',
      matchBorderRadius: false,
    },
  },
];

function nodeLabel(node: NodeOption): string {
  return node.name ? `${node.name} · ${node.type}` : node.id;
}

export function PrototypeActiveTargetInspector({
  scope,
  state,
  nodes,
  onMutation,
}: PrototypeActiveTargetInspectorProps) {
  const follow = scope.followActiveTarget;
  const bindings = scope.activeTargetBindings ?? [];

  const commitFollow = (patch: Partial<PrototypeFollowActiveTargetConfig>) => {
    const base = follow ?? { motion: { easing: 'ease-out', durationMs: 180 } };
    onMutation(
      { type: 'scope.follow-active-target.set', config: { ...base, ...patch } },
      'Configure Follow Active Target',
    );
  };

  const commitFollowField = (
    key: keyof PrototypeFollowActiveTargetConfig,
    rawValue: string,
  ) => {
    if (key === 'indicatorNodeId' || key === 'fallbackTargetNodeId') {
      const base = follow ?? { motion: { easing: 'ease-out', durationMs: 180 } };
      const config = { ...base } as PrototypeFollowActiveTargetConfig;
      if (rawValue) config[key] = rawValue;
      else delete config[key];
      onMutation(
        { type: 'scope.follow-active-target.set', config },
        'Configure Follow Active Target',
      );
      return;
    }
    if (key === 'followAxis' || key === 'anchorX' || key === 'anchorY' ||
        key === 'widthMode' || key === 'heightMode') {
      commitFollow({ [key]: rawValue } as Partial<PrototypeFollowActiveTargetConfig>);
    }
  };

  const commitDimension = (key: 'fixedWidth' | 'fixedHeight', raw: string) => {
    const base = follow ?? { motion: { easing: 'ease-out', durationMs: 180 } };
    const next = { ...base } as PrototypeFollowActiveTargetConfig;
    if (raw.trim() === '') delete next[key];
    else {
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0 || value > 1000000) return;
      next[key] = value;
    }
    onMutation({ type: 'scope.follow-active-target.set', config: next }, 'Set fixed follower size');
  };

  const commitOffset = (key: 'offsetX' | 'offsetY', raw: string) => {
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > 1000000) return;
    commitFollow({ [key]: value });
  };

  const setPreset = (preset: typeof PRESETS[number]) => {
    const base = follow ?? { motion: { easing: 'ease-out', durationMs: 180 } };
    onMutation(
      { type: 'scope.follow-active-target.set', config: { ...base, ...preset.values } },
      `Apply ${preset.label} follower preset`,
    );
  };

  const updateBinding = (index: number, patch: Partial<PrototypeActiveTargetBinding>) => {
    const next = bindings.map((binding, itemIndex) =>
      itemIndex === index ? { ...binding, ...patch } : binding,
    );
    onMutation(
      { type: 'scope.active-target-bindings.set', bindings: next },
      'Update active target item binding',
    );
  };

  const addBinding = () => {
    const usedNodes = new Set(bindings.map((binding) => binding.itemNodeId));
    const usedStates = new Set(bindings.map((binding) => binding.targetStateId));
    const node = nodes.find((item) => !usedNodes.has(item.id));
    const targetState = Object.values(scope.states).find((item) => !usedStates.has(item.id));
    if (!node || !targetState) return;
    onMutation(
      {
        type: 'scope.active-target-bindings.set',
        bindings: [...bindings, { itemNodeId: node.id, targetStateId: targetState.id, trigger: 'click' }],
      },
      'Add active target item binding',
    );
  };

  const removeBinding = (index: number) => {
    onMutation(
      {
        type: 'scope.active-target-bindings.set',
        bindings: bindings.filter((_, itemIndex) => itemIndex !== index),
      },
      'Remove active target item binding',
    );
  };

  const followToggleId = `prototype-follow-enabled-${scope.scopeId}`;
  return (
    <section class="prototype-active-target-inspector" data-testid="prototype-active-target-inspector">
      <div class="prototype-canvas-section-label">ACTIVE TARGET</div>
      <label class="prototype-field">
        <span>Target node for this state</span>
        <select
          data-testid="prototype-active-target-state-node"
          value={state.activeTargetNodeId ?? ''}
          onChange={(event) => onMutation(
            { type: 'state.active-target.set', stateId: state.id, nodeId: event.currentTarget.value || null },
            'Set active target for state',
          )}
        >
          <option value="">None</option>
          {nodes.filter((node) =>
            node.id === state.activeTargetNodeId ||
            !(scope.activeTargetBindings ?? []).some((binding) =>
              binding.itemNodeId === node.id && binding.targetStateId !== state.id))
            .map((node) => <option key={node.id} value={node.id}>{nodeLabel(node)}</option>)}
        </select>
      </label>

      <div class="prototype-canvas-section-label">FOLLOW ACTIVE TARGET</div>
      <label class="prototype-check-field" htmlFor={followToggleId}>
        <input
          id={followToggleId}
          data-testid="prototype-follow-active-target-enabled"
          type="checkbox"
          checked={Boolean(follow)}
          onChange={(event) => onMutation(
            {
              type: 'scope.follow-active-target.set',
              config: event.currentTarget.checked
                ? { motion: { easing: 'ease-out', durationMs: 180 } }
                : null,
            },
            event.currentTarget.checked ? 'Enable Follow Active Target' : 'Disable Follow Active Target (pill-less)',
          )}
        />
        <span>Enable follower indicator</span>
      </label>
      {!follow && <small class="prototype-muted">Pill-less mode: item-to-state bindings work without a visual follower.</small>}
      {follow && (
        <>
          <div class="prototype-fields-grid">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-testid={`prototype-follow-preset-${preset.id}`}
                onClick={() => setPreset(preset)}
              >{preset.label}</button>
            ))}
          </div>
          <label class="prototype-field">
            <span>Indicator node</span>
            <select
              data-testid="prototype-follow-indicator-node"
              value={follow.indicatorNodeId ?? ''}
              onChange={(event) => commitFollowField('indicatorNodeId', event.currentTarget.value)}
            >
              <option value="">None (pill-less)</option>
              {nodes.map((node) => <option key={node.id} value={node.id}>{nodeLabel(node)}</option>)}
            </select>
          </label>
          <label class="prototype-field">
            <span>Fallback target</span>
            <select
              data-testid="prototype-follow-fallback-node"
              value={follow.fallbackTargetNodeId ?? ''}
              onChange={(event) => commitFollowField('fallbackTargetNodeId', event.currentTarget.value)}
            >
              <option value="">Initial state's target</option>
              {nodes.map((node) => <option key={node.id} value={node.id}>{nodeLabel(node)}</option>)}
            </select>
          </label>
          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>Follow axis</span>
              <select data-testid="prototype-follow-axis" value={follow.followAxis ?? 'xy'} onChange={(event) => commitFollowField('followAxis', event.currentTarget.value)}>
                {FOLLOW_AXIS_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label class="prototype-field">
              <span>Width</span>
              <select data-testid="prototype-follow-width-mode" value={follow.widthMode ?? 'match'} onChange={(event) => commitFollowField('widthMode', event.currentTarget.value)}>
                {SIZE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label class="prototype-field">
              <span>Height</span>
              <select data-testid="prototype-follow-height-mode" value={follow.heightMode ?? 'match'} onChange={(event) => commitFollowField('heightMode', event.currentTarget.value)}>
                {SIZE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          </div>
          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>Anchor X</span>
              <select data-testid="prototype-follow-anchor-x" value={follow.anchorX ?? 'center'} onChange={(event) => commitFollowField('anchorX', event.currentTarget.value)}>
                {ANCHOR_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label class="prototype-field">
              <span>Anchor Y</span>
              <select data-testid="prototype-follow-anchor-y" value={follow.anchorY ?? 'center'} onChange={(event) => commitFollowField('anchorY', event.currentTarget.value)}>
                {ANCHOR_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          </div>
          <div class="prototype-fields-grid">
            {(follow.widthMode === 'fixed') && (
              <label class="prototype-field">
                <span>Fixed width</span>
                <input data-testid="prototype-follow-fixed-width" type="number" min="1" max="1000000" placeholder="Indicator width" value={follow.fixedWidth ?? ''} onChange={(event) => commitDimension('fixedWidth', event.currentTarget.value)} />
              </label>
            )}
            {(follow.heightMode === 'fixed') && (
              <label class="prototype-field">
                <span>Fixed height</span>
                <input data-testid="prototype-follow-fixed-height" type="number" min="1" max="1000000" placeholder="Indicator height" value={follow.fixedHeight ?? ''} onChange={(event) => commitDimension('fixedHeight', event.currentTarget.value)} />
              </label>
            )}
          </div>
          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>Offset X</span>
              <input data-testid="prototype-follow-offset-x" type="number" step="0.5" value={follow.offsetX ?? 0} onChange={(event) => commitOffset('offsetX', event.currentTarget.value)} />
            </label>
            <label class="prototype-field">
              <span>Offset Y</span>
              <input data-testid="prototype-follow-offset-y" type="number" step="0.5" value={follow.offsetY ?? 0} onChange={(event) => commitOffset('offsetY', event.currentTarget.value)} />
            </label>
          </div>
          <label class="prototype-check-field">
            <input
              data-testid="prototype-follow-match-radius"
              type="checkbox"
              checked={follow.matchBorderRadius === true}
              onChange={(event) => commitFollow({ matchBorderRadius: event.currentTarget.checked })}
            />
            <span>Match target corner radius</span>
          </label>
        </>
      )}

      <div class="prototype-canvas-section-label">ACTIVE TARGET ITEM BINDINGS</div>
      <small class="prototype-muted">One binding routes an item to a state from any current state. No transition web is generated.</small>
      {bindings.map((binding, index) => (
        <div class="prototype-active-target-binding" key={`${binding.itemNodeId}-${index}`} data-testid="prototype-active-target-binding">
          <label class="prototype-field">
            <span>Item</span>
            <select
              data-testid={`prototype-active-binding-item-${index}`}
              value={binding.itemNodeId}
              onChange={(event) => updateBinding(index, { itemNodeId: event.currentTarget.value })}
            >
              {nodes.filter((node) => node.id === binding.itemNodeId || !bindings.some((other, otherIndex) => otherIndex !== index && other.itemNodeId === node.id))
                .map((node) => <option key={node.id} value={node.id}>{nodeLabel(node)}</option>)}
            </select>
          </label>
          <label class="prototype-field">
            <span>Target state</span>
            <select
              data-testid={`prototype-active-binding-state-${index}`}
              value={binding.targetStateId}
              onChange={(event) => updateBinding(index, { targetStateId: event.currentTarget.value })}
            >
              {Object.values(scope.states).filter((candidate) =>
                candidate.id === binding.targetStateId || !bindings.some((other, otherIndex) => otherIndex !== index && other.targetStateId === candidate.id))
                .map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>
          <label class="prototype-field">
            <span>Trigger</span>
            <select
              data-testid={`prototype-active-binding-trigger-${index}`}
              value={binding.trigger ?? 'click'}
              onChange={(event) => updateBinding(index, { trigger: event.currentTarget.value as PrototypeActiveTargetBinding['trigger'] })}
            >
              <option value="click">Click</option>
              <option value="hover">Hover (reversible)</option>
              <option value="focus">Focus (reversible)</option>
            </select>
          </label>
          <button type="button" data-testid={`prototype-active-binding-remove-${index}`} onClick={() => removeBinding(index)}>Remove</button>
        </div>
      ))}
      <button
        type="button"
        data-testid="prototype-active-binding-add"
        disabled={nodes.length <= bindings.length || Object.keys(scope.states).length <= bindings.length}
        onClick={addBinding}
      >+ Add item binding</button>
    </section>
  );
}
