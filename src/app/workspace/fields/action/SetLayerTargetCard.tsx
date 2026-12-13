import type { JSX } from 'preact';
import type { Dispatch, StateUpdater } from 'preact/hooks';
import type { DesignNode } from '../../../../core/document/types';
import {
  formatSetLayerPropertyCompactValue,
  getSetLayerPropertyLabel,
  SET_LAYER_PROPERTY_KINDS,
  type PipelineOriginChildRef,
  type PipelineOriginRef,
  type SetLayerPropertyAction,
  type SetLayerPropertyKind,
  type SetLayerTargetActionGroup,
  type SetLayerTargetSelector,
  type UpstreamOutputOption,
} from '../../../../engines/prototype';
import { renderSetLayerPropertyCard } from './SetLayerPropertyCard';

export interface SetLayerTargetCardProps {
  readonly nodeId: string;
  readonly group: SetLayerTargetActionGroup;
  readonly targetIndex: number;
  readonly targetDisplayName: string;
  readonly isLegacyMode: boolean;
  readonly isTargetCollapsed: boolean;
  readonly canRemoveTarget: boolean;
  readonly primaryOrigin: PipelineOriginRef | null;
  readonly upstreamOrigins: readonly PipelineOriginRef[];
  readonly upstreamOutputs: readonly UpstreamOutputOption[];
  readonly allPipelineChildren: readonly PipelineOriginChildRef[];
  readonly seenPipelineChildIds: ReadonlySet<string>;
  readonly otherUsedOverrideIds: ReadonlySet<string>;
  readonly otherUsedPipelineKeys: ReadonlySet<string>;
  readonly overrideCandidates: readonly DesignNode[];
  readonly collapsedSetLayerProps: Record<string, boolean>;
  readonly transformModeByNodeId: Record<string, 'visual' | 'css'>;
  readonly setTransformModeByNodeId: Dispatch<StateUpdater<Record<string, 'visual' | 'css'>>>;
  readonly activeTransformPreviewNodeId?: string | null;
  readonly onToggleTransformPreview?: (logicNodeId: string | null) => void;
  readonly onToggleTargetCollapse: () => void;
  readonly onTogglePropertyCollapse: (propCollapseKey: string) => void;
  readonly onRemoveTarget: () => void;
  readonly onUpdateTargetSelector: (patch: Partial<SetLayerTargetSelector>) => void;
  readonly onAddProperty: () => void;
  readonly onRemoveProperty: (propId: string) => void;
  readonly onUpdatePropertyAction: (propId: string, patch: Partial<SetLayerPropertyAction>) => void;
}

export function renderSetLayerTargetCard({
  nodeId,
  group,
  targetIndex,
  targetDisplayName,
  isLegacyMode,
  isTargetCollapsed,
  canRemoveTarget,
  primaryOrigin,
  upstreamOrigins,
  upstreamOutputs,
  allPipelineChildren,
  seenPipelineChildIds,
  otherUsedOverrideIds,
  otherUsedPipelineKeys,
  overrideCandidates,
  collapsedSetLayerProps,
  transformModeByNodeId,
  setTransformModeByNodeId,
  activeTransformPreviewNodeId,
  onToggleTransformPreview,
  onToggleTargetCollapse,
  onTogglePropertyCollapse,
  onRemoveTarget,
  onUpdateTargetSelector,
  onAddProperty,
  onRemoveProperty,
  onUpdatePropertyAction,
}: SetLayerTargetCardProps): JSX.Element {
  const usedPropKindsInGroup = new Set<SetLayerPropertyKind>(
    group.properties.map((p) => p.property),
  );
  const canAddMoreProperties = usedPropKindsInGroup.size < SET_LAYER_PROPERTY_KINDS.length;
  const missingSavedChild =
    group.target.pipelineChildId !== ''
    && !seenPipelineChildIds.has(group.target.pipelineChildId);

  return (
    <div
      key={group.id}
      class={`nl-sl-target-card${isTargetCollapsed ? ' is-collapsed' : ''}`}
      data-testid={`nl-set-layer-target-card-${group.id}`}
    >
      <div class="nl-sl-target-header">
        <button
          type="button"
          class="nl-sl-target-toggle"
          aria-expanded={!isTargetCollapsed}
          data-testid={`nl-set-layer-target-toggle-${group.id}`}
          onClick={onToggleTargetCollapse}
        >
          <span class="nl-sl-chevron" aria-hidden="true">
            {isTargetCollapsed ? '▸' : '▾'}
          </span>
          <span class="nl-sl-target-title">
            Target {targetIndex + 1} · {targetDisplayName}
          </span>
          <span class="nl-sl-summary-badge">
            {group.properties.length} {group.properties.length === 1 ? 'prop' : 'props'}
          </span>
        </button>
        {canRemoveTarget && (
          <button
            type="button"
            class="nl-sl-remove-btn"
            aria-label={`Remove Target ${targetIndex + 1} (${targetDisplayName})`}
            title="Remove target"
            data-testid={`nl-set-layer-remove-target-${group.id}`}
            onClick={onRemoveTarget}
          >
            ×
          </button>
        )}
      </div>

      {isTargetCollapsed ? (
        <div class="nl-sl-collapsed-summary" data-testid={`nl-set-layer-target-summary-${group.id}`}>
          {group.properties.map((p) => `${getSetLayerPropertyLabel(p.property)}: ${formatSetLayerPropertyCompactValue(p)}`).join(' · ')}
        </div>
      ) : (
        <div class="nl-sl-target-body">
          <div
            class="nl-pipeline-target-box"
            data-testid={targetIndex === 0 ? 'nl-pipeline-target-box' : `nl-pipeline-target-box-${group.id}`}
          >
            <div class="nl-field">
              <span>Target resolution</span>
              <div class="nl-target-mode-toggle" role="group" aria-label={`Target ${targetIndex + 1} resolution mode`}>
                <button
                  type="button"
                  class={`nl-target-mode-btn ${group.target.targetMode === 'pipeline' ? 'is-active' : ''}`}
                  aria-pressed={group.target.targetMode === 'pipeline'}
                  title="Inherit from Pipeline"
                  disabled={
                    group.target.targetMode !== 'pipeline'
                    && otherUsedPipelineKeys.has(group.target.pipelineChildId)
                  }
                  onClick={() => onUpdateTargetSelector({ targetMode: 'pipeline' })}
                >
                  Inherit Pipeline
                </button>
                <button
                  type="button"
                  class={`nl-target-mode-btn ${group.target.targetMode === 'override' ? 'is-active' : ''}`}
                  aria-pressed={group.target.targetMode === 'override'}
                  title="Override Target"
                  onClick={() => onUpdateTargetSelector({ targetMode: 'override' })}
                >
                  Override Target
                </button>
              </div>
            </div>

            {group.target.targetMode === 'pipeline' ? (
              primaryOrigin ? (
                <>
                  <div class="nl-pipeline-origin-chip">
                    <strong>Origin: {primaryOrigin.name}</strong>
                    <span>
                      {primaryOrigin.type}
                      {allPipelineChildren.length > 0 ? ` · ${allPipelineChildren.length} children` : ''}
                      {upstreamOrigins.length > 1 ? ` · +${upstreamOrigins.length - 1} more` : ''}
                    </span>
                  </div>
                  <label class="nl-field">
                    <span>Pipeline layer (Origin or Child)</span>
                    <select
                      class={`select-field ${missingSavedChild ? 'is-disconnected' : ''}`}
                      aria-label={`Target ${targetIndex + 1} pipeline target layer`}
                      value={group.target.pipelineChildId}
                      onChange={(event) =>
                        onUpdateTargetSelector({ pipelineChildId: event.currentTarget.value })
                      }
                    >
                      <option value="" disabled={otherUsedPipelineKeys.has('')}>
                        Origin · {primaryOrigin.name} ({primaryOrigin.type})
                        {otherUsedPipelineKeys.has('') ? ' (used)' : ''}
                      </option>
                      {allPipelineChildren.map((child) => (
                        <option
                          key={child.id}
                          value={child.id}
                          disabled={otherUsedPipelineKeys.has(child.id)}
                        >
                          Child · {child.name} ({child.type})
                          {otherUsedPipelineKeys.has(child.id) ? ' (used)' : ''}
                        </option>
                      ))}
                      {missingSavedChild && (
                        <option value={group.target.pipelineChildId}>
                          ⚠ Missing child ({group.target.pipelineChildId})
                        </option>
                      )}
                    </select>
                  </label>
                </>
              ) : (
                <div class="nl-pipeline-origin-chip is-disconnected">
                  <strong>No upstream pipeline origin</strong>
                  <span>
                    Connect an upstream Event (e.g. On Click) or switch to Override Target.
                  </span>
                </div>
              )
            ) : (
              <label class="nl-field">
                <span>Target layer</span>
                <select
                  class="select-field"
                  aria-label={`Target ${targetIndex + 1} layer`}
                  data-testid={`nl-set-layer-target-select-${group.id}`}
                  value={group.target.targetNodeId}
                  onChange={(event) =>
                    onUpdateTargetSelector({ targetNodeId: event.currentTarget.value })
                  }
                >
                  <option value="">Select layer…</option>
                  {overrideCandidates.map((item) => {
                    const alreadyUsed = otherUsedOverrideIds.has(item.id);
                    return (
                      <option key={item.id} value={item.id} disabled={alreadyUsed}>
                        {item.name} ({item.type}){alreadyUsed ? ' · already targeted' : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
            )}
          </div>

          <div class="nl-sl-prop-list">
            {group.properties.map((propItem, propIndex) => {
              const propCollapseKey = `${nodeId}:${group.id}:${propItem.id}`;
              const pipelineTargetId = group.target.pipelineChildId
                ? (seenPipelineChildIds.has(group.target.pipelineChildId) ? group.target.pipelineChildId : '')
                : (primaryOrigin?.layerId ?? '');
              const resolvedTargetId = group.target.targetMode === 'pipeline'
                ? pipelineTargetId
                : group.target.targetNodeId;
              const targetNode = resolvedTargetId
                ? overrideCandidates.find((candidate) => candidate.id === resolvedTargetId)
                : undefined;
              return renderSetLayerPropertyCard({
                nodeId,
                groupId: group.id,
                targetIndex,
                propItem,
                propIndex,
                isLegacyMode,
                isCollapsed: Boolean(collapsedSetLayerProps[propCollapseKey]),
                canRemove: group.properties.length > 1,
                usedPropKindsInGroup,
                upstreamOutputs,
                transformModeByNodeId,
                setTransformModeByNodeId,
                activeTransformPreviewNodeId,
                targetNodeBounds: targetNode
                  ? { x: targetNode.x, y: targetNode.y, width: targetNode.width, height: targetNode.height }
                  : undefined,
                targetNodeTransformOrigin: targetNode?.transformOrigin,
                onToggleTransformPreview,
                onToggleCollapse: () => onTogglePropertyCollapse(propCollapseKey),
                onRemoveProperty: () => onRemoveProperty(propItem.id),
                onUpdateProperty: (patch) => onUpdatePropertyAction(propItem.id, patch),
              });
            })}
          </div>

          <button
            type="button"
            class="nl-sl-add-btn"
            disabled={!canAddMoreProperties}
            data-testid={`nl-set-layer-add-property-${group.id}`}
            onClick={onAddProperty}
          >
            + Add Property
          </button>
        </div>
      )}
    </div>
  );
}
