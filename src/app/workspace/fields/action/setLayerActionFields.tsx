import type { JSX } from 'preact';
import {
  buildLegacySetLayerAsMultiConfig,
  buildNextStableSetLayerId,
  createDefaultSetLayerPropertyAction,
  createDefaultSetLayerTargetGroup,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  SET_LAYER_ACTIONS_FIELD,
  SET_LAYER_PROPERTY_KINDS,
  type PipelineOriginChildRef,
  type SetLayerMultiActionConfigV1,
  type SetLayerPropertyAction,
  type SetLayerPropertyKind,
  type SetLayerTargetSelector,
} from '../../../../engines/prototype';
import type { NodeLogicFieldContext } from '../shared/types';
import { renderSetLayerTargetCard } from './SetLayerTargetCard';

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
      targets: editorConfig.targets.map((group) => {
        if (group.id !== groupId) return group;

        if (patch.targetMode === 'pipeline') {
          return {
            ...group,
            target: {
              targetMode: 'pipeline',
              targetNodeId: '',
              pipelineChildId: '',
            },
          };
        }

        if (patch.targetMode === 'override') {
          return {
            ...group,
            target: {
              targetMode: 'override',
              targetNodeId: group.target.targetMode === 'override' ? group.target.targetNodeId : '',
              pipelineChildId: '',
            },
          };
        }

        return { ...group, target: { ...group.target, ...patch } };
      }),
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
      if (patch.transformOrigin !== undefined) scalarPatch.transformOrigin = patch.transformOrigin;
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

      {editorConfig.targets.map((group, targetIndex) => {
        const targetCollapseKey = `${node.id}:${group.id}`;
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

        const singlePropKind = group.properties.length === 1 ? group.properties[0].property : null;
        const overrideCandidates =
          singlePropKind === 'text' && textNodes.length > 0
            ? textNodes
            : singlePropKind === 'fill' && fillableNodes.length > 0
              ? fillableNodes
              : scopedAstNodes;

        return renderSetLayerTargetCard({
          nodeId: node.id,
          group,
          targetIndex,
          targetDisplayName: resolveGroupTargetLabel(group.target),
          isLegacyMode,
          isTargetCollapsed: Boolean(collapsedSetLayerTargets[targetCollapseKey]),
          canRemoveTarget: editorConfig.targets.length > 1,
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
          onToggleTargetCollapse: () =>
            setCollapsedSetLayerTargets((prev) => ({
              ...prev,
              [targetCollapseKey]: !prev[targetCollapseKey],
            })),
          onTogglePropertyCollapse: (propCollapseKey) =>
            setCollapsedSetLayerProps((prev) => ({
              ...prev,
              [propCollapseKey]: !prev[propCollapseKey],
            })),
          onRemoveTarget: () => handleRemoveTarget(group.id),
          onUpdateTargetSelector: (patch) => updateTargetSelector(group.id, patch),
          onAddProperty: () => handleAddProperty(group.id),
          onRemoveProperty: (propId) => handleRemoveProperty(group.id, propId),
          onUpdatePropertyAction: (propId, patch) => updatePropertyAction(group.id, propId, patch),
        });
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
