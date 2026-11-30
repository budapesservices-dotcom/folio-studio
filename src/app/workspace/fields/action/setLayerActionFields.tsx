import type { JSX } from 'preact';
import { isSafeCssColorValue } from '../../../../core/document/tokens';
import {
  buildLegacySetLayerAsMultiConfig,
  buildNextStableSetLayerId,
  createDefaultSetLayerPropertyAction,
  createDefaultSetLayerTargetGroup,
  DEFAULT_LAYER_SPRING_PARAMS,
  formatSetLayerPropertyCompactValue,
  getSetLayerPropertyLabel,
  isSetLayerPropertyKind,
  parsePipelineRef,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  SET_LAYER_ACTIONS_FIELD,
  SET_LAYER_EASING_OPTIONS,
  SET_LAYER_PROPERTY_KINDS,
  type PipelineOriginChildRef,
  type SetLayerMultiActionConfigV1,
  type SetLayerPropertyAction,
  type SetLayerPropertyKind,
  type SetLayerTargetSelector,
} from '../../../../engines/prototype';
import type { NodeLogicFieldContext } from '../shared/types';
import { renderSetLayerTransformEditor } from './setLayerTransformFields';

export function renderSetLayerActionFields(ctx: NodeLogicFieldContext): JSX.Element {
  const {
    node,
    scopedAstNodes,
    astNodesById,
    upstreamOrigins,
    upstreamOutputs,
    textNodes,
    fillableNodes,
    transformModeByNodeId,
    setTransformModeByNodeId,
    collapsedSetLayerTargets,
    setCollapsedSetLayerTargets,
    collapsedSetLayerProps,
    setCollapsedSetLayerProps,
    activeTransformPreviewNodeId,
    onToggleTransformPreview,
    onUpdateNodeData,
  } = ctx;

  const parsedMulti = parseSetLayerActionsConfig(node.data);
  if (parsedMulti.mode === 'invalid') {
    return (
      <div class="nl-sl-invalid-banner" role="alert" data-testid="nl-set-layer-invalid-banner">
        <strong>Invalid Multi-Action Set Layer configuration</strong>
        <ul class="nl-sl-invalid-list">
          {parsedMulti.errors.map((err, idx) => (
            <li key={`${err.code}-${idx}`}>{err.message}</li>
          ))}
        </ul>
        <button
          type="button"
          class="nl-inline-reset-btn"
          data-testid="nl-set-layer-reset-invalid"
          onClick={() => onUpdateNodeData(node.id, { [SET_LAYER_ACTIONS_FIELD]: null })}
        >
          Reset to Single Target
        </button>
      </div>
    );
  }

  const isLegacyMode = parsedMulti.mode === 'legacy';
  const editorConfig: SetLayerMultiActionConfigV1 = isLegacyMode
    ? buildLegacySetLayerAsMultiConfig(node.data)
    : parsedMulti.config;

  const primaryOrigin = upstreamOrigins[0] ?? null;
  const allPipelineChildren: PipelineOriginChildRef[] = [];
  const seenPipelineChildIds = new Set<string>();
  for (const origin of upstreamOrigins) {
    for (const child of origin.children ?? []) {
      if (seenPipelineChildIds.has(child.id)) continue;
      seenPipelineChildIds.add(child.id);
      allPipelineChildren.push(child);
    }
  }

  const commitMultiConfig = (nextConfig: SetLayerMultiActionConfigV1) => {
    onUpdateNodeData(node.id, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig(nextConfig),
    });
  };

  const updateTargetSelector = (groupId: string, patch: Partial<SetLayerTargetSelector>) => {
    if (isLegacyMode) {
      const scalarPatch: Record<string, string | number | boolean | null> = {};
      if (patch.targetMode !== undefined) scalarPatch.targetMode = patch.targetMode;
      if (patch.targetNodeId !== undefined) scalarPatch.targetNodeId = patch.targetNodeId;
      if (patch.pipelineChildId !== undefined) scalarPatch.pipelineChildId = patch.pipelineChildId;
      onUpdateNodeData(node.id, scalarPatch);
      return;
    }
    commitMultiConfig({
      ...editorConfig,
      targets: editorConfig.targets.map((group) =>
        group.id === groupId
          ? { ...group, target: { ...group.target, ...patch } }
          : group,
      ),
    });
  };

  const updatePropertyAction = (
    groupId: string,
    propId: string,
    patch: Partial<SetLayerPropertyAction>,
  ) => {
    if (isLegacyMode) {
      const scalarPatch: Record<string, string | number | boolean | null> = {};
      if (patch.property !== undefined) scalarPatch.property = patch.property;
      if (patch.pipelineRef !== undefined) scalarPatch.pipelineRef = patch.pipelineRef;
      if (patch.visibleMode !== undefined) scalarPatch.visibleMode = patch.visibleMode;
      if (patch.fill !== undefined) scalarPatch.fill = patch.fill;
      if (patch.opacity !== undefined) scalarPatch.opacity = patch.opacity;
      if (patch.transform !== undefined) scalarPatch.transform = patch.transform;
      if (patch.text !== undefined) scalarPatch.text = patch.text;
      if (patch.imageUrl !== undefined) scalarPatch.imageUrl = patch.imageUrl;
      if (patch.disabled !== undefined) scalarPatch.disabled = patch.disabled;
      if (patch.transitionMs !== undefined) scalarPatch.transitionMs = patch.transitionMs;
      if (patch.transitionEasing !== undefined) scalarPatch.transitionEasing = patch.transitionEasing;
      if (patch.springStiffness !== undefined) scalarPatch.springStiffness = patch.springStiffness;
      if (patch.springDamping !== undefined) scalarPatch.springDamping = patch.springDamping;
      if (patch.springMass !== undefined) scalarPatch.springMass = patch.springMass;
      onUpdateNodeData(node.id, scalarPatch);
      return;
    }
    commitMultiConfig({
      ...editorConfig,
      targets: editorConfig.targets.map((group) => {
        if (group.id !== groupId) return group;
        return {
          ...group,
          properties: group.properties.map((item) =>
            item.id === propId ? { ...item, ...patch } : item,
          ),
        };
      }),
    });
  };

  const handleAddProperty = (groupId: string) => {
    const group = editorConfig.targets.find((item) => item.id === groupId);
    if (!group) return;
    const usedKinds = new Set<SetLayerPropertyKind>(group.properties.map((p) => p.property));
    const nextKind = SET_LAYER_PROPERTY_KINDS.find((kind) => !usedKinds.has(kind));
    if (!nextKind) return;
    const newPropId = buildNextStableSetLayerId(
      'prop',
      group.properties.map((p) => p.id),
    );
    const newProp = createDefaultSetLayerPropertyAction(nextKind, newPropId);
    const targetKey = `${node.id}:${groupId}`;
    const propKey = `${node.id}:${groupId}:${newPropId}`;
    setCollapsedSetLayerTargets((prev) => ({ ...prev, [targetKey]: false }));
    setCollapsedSetLayerProps((prev) => ({ ...prev, [propKey]: false }));
    commitMultiConfig({
      ...editorConfig,
      targets: editorConfig.targets.map((item) =>
        item.id === groupId
          ? { ...item, properties: [...item.properties, newProp] }
          : item,
      ),
    });
  };

  const handleRemoveProperty = (groupId: string, propId: string) => {
    const group = editorConfig.targets.find((item) => item.id === groupId);
    if (!group || group.properties.length <= 1) return;
    commitMultiConfig({
      ...editorConfig,
      targets: editorConfig.targets.map((item) =>
        item.id === groupId
          ? { ...item, properties: item.properties.filter((p) => p.id !== propId) }
          : item,
      ),
    });
  };

  const handleAddTarget = () => {
    const usedOverrideIds = new Set<string>();
    for (const group of editorConfig.targets) {
      if (group.target.targetMode === 'override' && group.target.targetNodeId) {
        usedOverrideIds.add(group.target.targetNodeId);
      }
    }
    const firstUnusedLayer = scopedAstNodes.find((item) => !usedOverrideIds.has(item.id));
    const newTargetId = buildNextStableSetLayerId(
      'target',
      editorConfig.targets.map((t) => t.id),
    );
    const newGroup = createDefaultSetLayerTargetGroup(newTargetId, 'prop-1', {
      targetMode: 'override',
      targetNodeId: firstUnusedLayer?.id ?? '',
      property: 'fill',
    });
    setCollapsedSetLayerTargets((prev) => ({ ...prev, [`${node.id}:${newTargetId}`]: false }));
    setCollapsedSetLayerProps((prev) => ({ ...prev, [`${node.id}:${newTargetId}:prop-1`]: false }));
    commitMultiConfig({
      ...editorConfig,
      targets: [...editorConfig.targets, newGroup],
    });
  };

  const handleRemoveTarget = (groupId: string) => {
    if (editorConfig.targets.length <= 1) return;
    commitMultiConfig({
      ...editorConfig,
      targets: editorConfig.targets.filter((item) => item.id !== groupId),
    });
  };

  const resolveGroupTargetLabel = (selector: SetLayerTargetSelector): string => {
    if (selector.targetMode === 'pipeline') {
      if (selector.pipelineChildId) {
        const childMatch = allPipelineChildren.find((c) => c.id === selector.pipelineChildId);
        return `Pipeline · ${childMatch?.name ?? selector.pipelineChildId}`;
      }
      return primaryOrigin ? `Pipeline · ${primaryOrigin.name}` : 'Pipeline Origin';
    }
    if (!selector.targetNodeId) return 'Select layer';
    return astNodesById.get(selector.targetNodeId)?.name ?? selector.targetNodeId;
  };

  const totalPropsCount = editorConfig.targets.reduce((sum, g) => sum + g.properties.length, 0);
  const showBulkExpandControls = editorConfig.targets.length > 1 || totalPropsCount > 1;

  const handleSetAllCollapsed = (collapsed: boolean) => {
    const nextTargets: Record<string, boolean> = {};
    const nextProps: Record<string, boolean> = {};
    for (const group of editorConfig.targets) {
      nextTargets[`${node.id}:${group.id}`] = collapsed;
      for (const prop of group.properties) {
        nextProps[`${node.id}:${group.id}:${prop.id}`] = collapsed;
      }
    }
    setCollapsedSetLayerTargets((prev) => ({ ...prev, ...nextTargets }));
    setCollapsedSetLayerProps((prev) => ({ ...prev, ...nextProps }));
  };

  return (
    <div class="nl-sl-multi-stack" data-testid="nl-set-layer-multi-editor">
      {showBulkExpandControls && (
        <div class="nl-sl-multi-toolbar">
          <span class="nl-sl-summary-meta">
            {editorConfig.targets.length} {editorConfig.targets.length === 1 ? 'target' : 'targets'} · {totalPropsCount} {totalPropsCount === 1 ? 'property' : 'properties'}
          </span>
          <div class="nl-sl-toolbar-btns">
            <button
              type="button"
              class="nl-inline-reset-btn"
              data-testid="nl-set-layer-expand-all"
              onClick={() => handleSetAllCollapsed(false)}
            >
              Expand All
            </button>
            <button
              type="button"
              class="nl-inline-reset-btn"
              data-testid="nl-set-layer-collapse-all"
              onClick={() => handleSetAllCollapsed(true)}
            >
              Collapse All
            </button>
          </div>
        </div>
      )}

      {editorConfig.targets.map((group, tIdx) => {
        const targetCollapseKey = `${node.id}:${group.id}`;
        const isTargetCollapsed = Boolean(collapsedSetLayerTargets[targetCollapseKey]);
        const targetDisplayName = resolveGroupTargetLabel(group.target);
        const otherUsedOverrideIds = new Set<string>();
        const otherUsedPipelineKeys = new Set<string>();
        for (const other of editorConfig.targets) {
          if (other.id === group.id) continue;
          if (other.target.targetMode === 'override' && other.target.targetNodeId) {
            otherUsedOverrideIds.add(other.target.targetNodeId);
          } else if (other.target.targetMode === 'pipeline') {
            otherUsedPipelineKeys.add(other.target.pipelineChildId);
          }
        }

        const usedPropKindsInGroup = new Set<SetLayerPropertyKind>(
          group.properties.map((p) => p.property),
        );
        const canAddMoreProperties = usedPropKindsInGroup.size < SET_LAYER_PROPERTY_KINDS.length;
        const singlePropKind = group.properties.length === 1 ? group.properties[0].property : null;
        const overrideCandidates =
          singlePropKind === 'text' && textNodes.length > 0
            ? textNodes
            : singlePropKind === 'fill' && fillableNodes.length > 0
              ? fillableNodes
              : scopedAstNodes;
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
                onClick={() =>
                  setCollapsedSetLayerTargets((prev) => ({
                    ...prev,
                    [targetCollapseKey]: !prev[targetCollapseKey],
                  }))
                }
              >
                <span class="nl-sl-chevron" aria-hidden="true">
                  {isTargetCollapsed ? '▸' : '▾'}
                </span>
                <span class="nl-sl-target-title">
                  Target {tIdx + 1} · {targetDisplayName}
                </span>
                <span class="nl-sl-summary-badge">
                  {group.properties.length} {group.properties.length === 1 ? 'prop' : 'props'}
                </span>
              </button>
              {editorConfig.targets.length > 1 && (
                <button
                  type="button"
                  class="nl-sl-remove-btn"
                  aria-label={`Remove Target ${tIdx + 1} (${targetDisplayName})`}
                  title="Remove target"
                  data-testid={`nl-set-layer-remove-target-${group.id}`}
                  onClick={() => handleRemoveTarget(group.id)}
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
                  data-testid={tIdx === 0 ? 'nl-pipeline-target-box' : `nl-pipeline-target-box-${group.id}`}
                >
                  <div class="nl-field">
                    <span>Target resolution</span>
                    <div class="nl-target-mode-toggle" role="group" aria-label={`Target ${tIdx + 1} resolution mode`}>
                      <button
                        type="button"
                        class={`nl-target-mode-btn ${group.target.targetMode === 'pipeline' ? 'is-active' : ''}`}
                        aria-pressed={group.target.targetMode === 'pipeline'}
                        title="Inherit from Pipeline"
                        disabled={
                          group.target.targetMode !== 'pipeline'
                          && otherUsedPipelineKeys.has(group.target.pipelineChildId)
                        }
                        onClick={() => updateTargetSelector(group.id, { targetMode: 'pipeline' })}
                      >
                        Inherit Pipeline
                      </button>
                      <button
                        type="button"
                        class={`nl-target-mode-btn ${group.target.targetMode === 'override' ? 'is-active' : ''}`}
                        aria-pressed={group.target.targetMode === 'override'}
                        title="Override Target"
                        onClick={() => updateTargetSelector(group.id, { targetMode: 'override' })}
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
                            aria-label={`Target ${tIdx + 1} pipeline target layer`}
                            value={group.target.pipelineChildId}
                            onChange={(event) =>
                              updateTargetSelector(group.id, { pipelineChildId: event.currentTarget.value })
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
                        aria-label={`Target ${tIdx + 1} layer`}
                        data-testid={`nl-set-layer-target-select-${group.id}`}
                        value={group.target.targetNodeId}
                        onChange={(event) =>
                          updateTargetSelector(group.id, { targetNodeId: event.currentTarget.value })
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
                  {group.properties.map((propItem, pIdx) => {
                    const propCollapseKey = `${node.id}:${group.id}:${propItem.id}`;
                    const isPropCollapsed = Boolean(collapsedSetLayerProps[propCollapseKey]);
                    const property = propItem.property;
                    const isPrimaryRow = tIdx === 0 && pIdx === 0;
                    const fillValue = typeof propItem.fill === 'string' ? propItem.fill : '#3B82F6';
                    const isHex = /^#[0-9a-fA-F]{6}$/.test(fillValue);
                    const currentRef = typeof propItem.pipelineRef === 'string' ? propItem.pipelineRef : '';
                    const isRefDisconnected =
                      currentRef !== '' && !upstreamOutputs.some((opt) => opt.refKey === currentRef);
                    const parsedSavedRef = parsePipelineRef(currentRef);
                    const transitionMsVal = typeof propItem.transitionMs === 'number' ? propItem.transitionMs : 0;
                    const transitionEasingVal = typeof propItem.transitionEasing === 'string'
                      ? propItem.transitionEasing
                      : 'ease-out';
                    const modeStateKey = isLegacyMode ? node.id : propCollapseKey;
                    const previewKey = isLegacyMode ? node.id : `${node.id}::${group.id}::${propItem.id}`;

                    return (
                      <div
                        key={propItem.id}
                        class={`nl-sl-prop-card${isPropCollapsed ? ' is-collapsed' : ''}`}
                        data-testid={`nl-set-layer-prop-card-${group.id}-${propItem.id}`}
                      >
                        <div class="nl-sl-prop-header">
                          <button
                            type="button"
                            class="nl-sl-prop-toggle"
                            aria-expanded={!isPropCollapsed}
                            data-testid={`nl-set-layer-prop-toggle-${group.id}-${propItem.id}`}
                            onClick={() =>
                              setCollapsedSetLayerProps((prev) => ({
                                ...prev,
                                [propCollapseKey]: !prev[propCollapseKey],
                              }))
                            }
                          >
                            <span class="nl-sl-chevron" aria-hidden="true">
                              {isPropCollapsed ? '▸' : '▾'}
                            </span>
                            <span class="nl-sl-prop-name">{getSetLayerPropertyLabel(property)}</span>
                            <span class="nl-sl-prop-summary nl-tabular">
                              {formatSetLayerPropertyCompactValue(propItem)}
                              {transitionMsVal > 0 ? ` · ${transitionMsVal}ms` : ''}
                            </span>
                          </button>
                          {group.properties.length > 1 && (
                            <button
                              type="button"
                              class="nl-sl-remove-btn"
                              aria-label={`Remove ${getSetLayerPropertyLabel(property)} from Target ${tIdx + 1}`}
                              title="Remove property"
                              data-testid={`nl-set-layer-remove-prop-${group.id}-${propItem.id}`}
                              onClick={() => handleRemoveProperty(group.id, propItem.id)}
                            >
                              ×
                            </button>
                          )}
                        </div>

                        {!isPropCollapsed && (
                          <div class="nl-sl-prop-body">
                            <label class="nl-field">
                              <span>Property to update</span>
                              <select
                                class="select-field"
                                aria-label={`Target ${tIdx + 1} property ${pIdx + 1} type`}
                                data-testid={`nl-set-layer-prop-select-${group.id}-${propItem.id}`}
                                value={property}
                                onChange={(event) => {
                                  const nextVal = event.currentTarget.value;
                                  if (!isSetLayerPropertyKind(nextVal)) return;
                                  const patch: Partial<SetLayerPropertyAction> =
                                    currentRef.trim().length > 0
                                      ? { property: nextVal, pipelineRef: '' }
                                      : { property: nextVal };
                                  updatePropertyAction(group.id, propItem.id, patch);
                                }}
                              >
                                <option value="visible" disabled={property !== 'visible' && usedPropKindsInGroup.has('visible')}>
                                  Visible (Show / Hide / Toggle)
                                </option>
                                <option value="fill" disabled={property !== 'fill' && usedPropKindsInGroup.has('fill')}>
                                  Fill Color
                                </option>
                                <option value="opacity" disabled={property !== 'opacity' && usedPropKindsInGroup.has('opacity')}>
                                  Opacity (0 – 1)
                                </option>
                                <option value="transform" disabled={property !== 'transform' && usedPropKindsInGroup.has('transform')}>
                                  Transform (scale / rotate / translate)
                                </option>
                                <option value="text" disabled={property !== 'text' && usedPropKindsInGroup.has('text')}>
                                  Text Content
                                </option>
                                <option value="image" disabled={property !== 'image' && usedPropKindsInGroup.has('image')}>
                                  Image Source URL
                                </option>
                                <option value="disabled" disabled={property !== 'disabled' && usedPropKindsInGroup.has('disabled')}>
                                  Disabled State
                                </option>
                              </select>
                            </label>

                            <div
                              class="nl-scoped-picker"
                              data-testid={isPrimaryRow ? 'nl-scoped-picker-pipelineRef' : `nl-scoped-picker-${group.id}-${propItem.id}`}
                            >
                              <label class="nl-field">
                                <span>Value from Pipeline (optional)</span>
                                <select
                                  class={`select-field ${isRefDisconnected ? 'is-disconnected' : ''}`}
                                  aria-label={`Target ${tIdx + 1} ${getSetLayerPropertyLabel(property)} value from pipeline`}
                                  value={currentRef}
                                  onChange={(event) =>
                                    updatePropertyAction(group.id, propItem.id, {
                                      pipelineRef: event.currentTarget.value,
                                    })
                                  }
                                >
                                  <option value="">Manual / Literal (or wired port)</option>
                                  {upstreamOutputs.map((opt) => (
                                    <option key={opt.refKey} value={opt.refKey}>
                                      {opt.label} ({opt.valueType})
                                    </option>
                                  ))}
                                  {isRefDisconnected && (
                                    <option value={currentRef}>
                                      ⚠ Disconnected ({parsedSavedRef ? parsedSavedRef.field : currentRef})
                                    </option>
                                  )}
                                </select>
                              </label>
                              {isRefDisconnected && (
                                <span class="nl-scoped-disconnected">
                                  Referenced upstream node is disconnected. Reconnect wire or clear selection.
                                </span>
                              )}
                            </div>

                            {property === 'visible' && (
                              <label class="nl-field">
                                <span>Visibility mode</span>
                                <select
                                  class="select-field"
                                  value={propItem.visibleMode ?? 'toggle'}
                                  onChange={(event) => {
                                    const v = event.currentTarget.value;
                                    if (v === 'show' || v === 'hide' || v === 'toggle') {
                                      updatePropertyAction(group.id, propItem.id, { visibleMode: v });
                                    }
                                  }}
                                >
                                  <option value="toggle">Toggle</option>
                                  <option value="show">Show</option>
                                  <option value="hide">Hide</option>
                                </select>
                              </label>
                            )}

                            {property === 'fill' && (
                              <div class="nl-field">
                                <span>Fill color</span>
                                <div class="nl-color-row">
                                  <input
                                    type="color"
                                    class="nl-color-swatch"
                                    aria-label={`Pick Target ${tIdx + 1} fill color`}
                                    value={isHex ? fillValue : '#3B82F6'}
                                    onInput={(event) =>
                                      updatePropertyAction(group.id, propItem.id, {
                                        fill: event.currentTarget.value,
                                      })
                                    }
                                  />
                                  <input
                                    class="nl-input nl-tabular"
                                    type="text"
                                    aria-label={`Target ${tIdx + 1} fill color value`}
                                    value={fillValue}
                                    onInput={(event) =>
                                      updatePropertyAction(group.id, propItem.id, {
                                        fill: event.currentTarget.value,
                                      })
                                    }
                                  />
                                </div>
                                {!isSafeCssColorValue(fillValue) && (
                                  <span class="nl-field-error">Enter a valid hex, rgb(), or hsl() color.</span>
                                )}
                              </div>
                            )}

                            {property === 'opacity' && (
                              <label class="nl-field">
                                <span>Opacity (0 – 1)</span>
                                <input
                                  class="nl-input nl-tabular"
                                  type="number"
                                  min={0}
                                  max={1}
                                  step={0.05}
                                  value={typeof propItem.opacity === 'number' ? propItem.opacity : 1}
                                  onInput={(event) => {
                                    const next = Math.max(0, Math.min(1, Number(event.currentTarget.value)));
                                    updatePropertyAction(group.id, propItem.id, {
                                      opacity: Number.isFinite(next) ? next : 1,
                                    });
                                  }}
                                />
                              </label>
                            )}

                            {property === 'transform' && renderSetLayerTransformEditor({
                              groupId: group.id,
                              propItem,
                              isPrimaryRow,
                              modeStateKey,
                              previewKey,
                              transformModeByNodeId,
                              setTransformModeByNodeId,
                              activeTransformPreviewNodeId,
                              onToggleTransformPreview,
                              onUpdateProperty: (patch) => updatePropertyAction(group.id, propItem.id, patch),
                            })}

                            {property === 'text' && (
                              <label class="nl-field">
                                <span>Fallback text (when Value port is unwired)</span>
                                <input
                                  class="nl-input"
                                  type="text"
                                  value={typeof propItem.text === 'string' ? propItem.text : ''}
                                  onInput={(event) =>
                                    updatePropertyAction(group.id, propItem.id, {
                                      text: event.currentTarget.value,
                                    })
                                  }
                                />
                              </label>
                            )}

                            {property === 'image' && (
                              <label class="nl-field">
                                <span>Image URL</span>
                                <input
                                  class="nl-input"
                                  type="text"
                                  placeholder="https://… or /assets/photo.png"
                                  value={typeof propItem.imageUrl === 'string' ? propItem.imageUrl : ''}
                                  onInput={(event) =>
                                    updatePropertyAction(group.id, propItem.id, {
                                      imageUrl: event.currentTarget.value,
                                    })
                                  }
                                />
                              </label>
                            )}

                            {property === 'disabled' && (
                              <label class="nl-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={Boolean(propItem.disabled)}
                                  onChange={(event) =>
                                    updatePropertyAction(group.id, propItem.id, {
                                      disabled: event.currentTarget.checked,
                                    })
                                  }
                                />
                                <span>Disable layer interaction</span>
                              </label>
                            )}

                            <div class="nl-field-grid nl-field-grid-2">
                              <label class="nl-field">
                                <span>Transition (ms)</span>
                                <input
                                  class="nl-input nl-tabular"
                                  type="number"
                                  min={0}
                                  max={5000}
                                  step={50}
                                  data-testid={isPrimaryRow ? 'nl-set-layer-transition-ms' : `nl-set-layer-transition-ms-${group.id}-${propItem.id}`}
                                  value={transitionMsVal}
                                  onInput={(event) => {
                                    const next = Math.max(0, Math.min(5000, Number(event.currentTarget.value)));
                                    updatePropertyAction(group.id, propItem.id, {
                                      transitionMs: Number.isFinite(next) ? next : 0,
                                    });
                                  }}
                                />
                              </label>
                              <label class="nl-field">
                                <span>Easing</span>
                                <select
                                  class="select-field"
                                  data-testid={isPrimaryRow ? 'nl-set-layer-transition-easing' : `nl-set-layer-transition-easing-${group.id}-${propItem.id}`}
                                  value={transitionEasingVal}
                                  onChange={(event) =>
                                    updatePropertyAction(group.id, propItem.id, {
                                      transitionEasing: event.currentTarget.value,
                                    })
                                  }
                                >
                                  {SET_LAYER_EASING_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>

                            {transitionEasingVal === 'spring' && (
                              <div
                                class="nl-field-grid nl-field-grid-2"
                                data-testid={isPrimaryRow ? 'nl-set-layer-spring-params' : `nl-set-layer-spring-params-${group.id}-${propItem.id}`}
                              >
                                <label class="nl-field">
                                  <span>Stiffness</span>
                                  <input
                                    class="nl-input nl-tabular"
                                    type="number"
                                    min={10}
                                    max={2000}
                                    step={10}
                                    data-testid={isPrimaryRow ? 'nl-spring-stiffness' : `nl-spring-stiffness-${group.id}-${propItem.id}`}
                                    value={
                                      typeof propItem.springStiffness === 'number'
                                        ? propItem.springStiffness
                                        : DEFAULT_LAYER_SPRING_PARAMS.stiffness
                                    }
                                    onInput={(event) => {
                                      const next = Math.max(10, Math.min(2000, Number(event.currentTarget.value)));
                                      updatePropertyAction(group.id, propItem.id, {
                                        springStiffness: Number.isFinite(next)
                                          ? next
                                          : DEFAULT_LAYER_SPRING_PARAMS.stiffness,
                                      });
                                    }}
                                  />
                                </label>
                                <label class="nl-field">
                                  <span>Damping</span>
                                  <input
                                    class="nl-input nl-tabular"
                                    type="number"
                                    min={1}
                                    max={200}
                                    step={1}
                                    data-testid={isPrimaryRow ? 'nl-spring-damping' : `nl-spring-damping-${group.id}-${propItem.id}`}
                                    value={
                                      typeof propItem.springDamping === 'number'
                                        ? propItem.springDamping
                                        : DEFAULT_LAYER_SPRING_PARAMS.damping
                                    }
                                    onInput={(event) => {
                                      const next = Math.max(1, Math.min(200, Number(event.currentTarget.value)));
                                      updatePropertyAction(group.id, propItem.id, {
                                        springDamping: Number.isFinite(next)
                                          ? next
                                          : DEFAULT_LAYER_SPRING_PARAMS.damping,
                                      });
                                    }}
                                  />
                                </label>
                                <label class="nl-field">
                                  <span>Mass</span>
                                  <input
                                    class="nl-input nl-tabular"
                                    type="number"
                                    min={0.1}
                                    max={20}
                                    step={0.1}
                                    data-testid={isPrimaryRow ? 'nl-spring-mass' : `nl-spring-mass-${group.id}-${propItem.id}`}
                                    value={
                                      typeof propItem.springMass === 'number'
                                        ? propItem.springMass
                                        : DEFAULT_LAYER_SPRING_PARAMS.mass
                                    }
                                    onInput={(event) => {
                                      const next = Math.max(0.1, Math.min(20, Number(event.currentTarget.value)));
                                      updatePropertyAction(group.id, propItem.id, {
                                        springMass: Number.isFinite(next)
                                          ? next
                                          : DEFAULT_LAYER_SPRING_PARAMS.mass,
                                      });
                                    }}
                                  />
                                </label>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  class="nl-sl-add-btn"
                  disabled={!canAddMoreProperties}
                  data-testid={`nl-set-layer-add-property-${group.id}`}
                  onClick={() => handleAddProperty(group.id)}
                >
                  + Add Property
                </button>
              </div>
            )}
          </div>
        );
      })}

      <button
        type="button"
        class="nl-sl-add-btn is-target"
        data-testid="nl-set-layer-add-target"
        onClick={handleAddTarget}
      >
        + Add Target
      </button>
    </div>
  );
}
