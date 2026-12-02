import { useState } from 'preact/hooks';
import type { ComponentDefinition, ComponentInstanceNode, DesignNode } from '../../core/document/types';
import {
  getNodeTargetMode,
  getScopedUpstreamOutputs,
  getUpstreamPipelineOrigins,
  type PipelineTargetMode,
} from '../../engines/prototype';
import { renderActionNodeFields } from './fields/action/actionFields';
import { renderEventNodeFields } from './fields/event/eventFields';
import { renderFlowNodeFields } from './fields/flow/flowFields';
import { renderLogicNodeFields } from './fields/logic/logicFields';
import { executeLiveProxyTest } from './fields/network/liveProxyTest';
import { renderNetworkNodeFields } from './fields/network/networkFields';
import type {
  LiveProxyTestState,
  NodeLogicFieldContext,
  NodeLogicNodeFieldsProps,
} from './fields/shared/types';
import { renderSourceNodeFields } from './fields/source/sourceFields';
import { renderStateNodeFields } from './fields/state/stateFields';

export type { NodeLogicNodeFieldsProps } from './fields/shared/types';

export function NodeLogicNodeFields({
  node,
  graph,
  scopedAstNodes,
  availableVariables,
  components,
  pages,
  themes,
  animations,
  stateMachines = [],
  onChangeTab,
  onUpdateNodeData,
  onToggleComponentNodeLogic,
  activeTransformPreviewNodeId = null,
  onToggleTransformPreview,
}: NodeLogicNodeFieldsProps) {
  const [transformModeByNodeId, setTransformModeByNodeId] = useState<Record<string, 'visual' | 'css'>>({});
  const [collapsedSetLayerTargets, setCollapsedSetLayerTargets] = useState<Record<string, boolean>>({});
  const [collapsedSetLayerProps, setCollapsedSetLayerProps] = useState<Record<string, boolean>>({});
  const [liveTestState, setLiveTestState] = useState<LiveProxyTestState | null>(null);

  const runLiveProxyTest = (rawUrl: string, method: string, body?: string, useAuth?: boolean) =>
    executeLiveProxyTest({
      nodeId: node.id,
      graph,
      rawUrl,
      method,
      body,
      useAuth,
      setLiveTestState,
    });

  const targetNodeId = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId : '';
  const variableId = typeof node.data.variableId === 'string' ? node.data.variableId : '';
  const targetMode: PipelineTargetMode = getNodeTargetMode(node);
  const pipelineChildId = typeof node.data.pipelineChildId === 'string' ? node.data.pipelineChildId : '';

  const astNodesById = new Map<string, DesignNode>(scopedAstNodes.map((item) => [item.id, item]));
  const componentsById = new Map<string, ComponentDefinition>(components.map((item) => [item.id, item]));

  const upstreamOrigins = graph
    ? getUpstreamPipelineOrigins(
        graph.nodes,
        graph.connections,
        node.id,
        astNodesById,
        componentsById,
        animations,
      )
    : [];
  const upstreamOutputs = graph
    ? getScopedUpstreamOutputs(
        graph.nodes,
        graph.connections,
        node.id,
        astNodesById,
        componentsById,
        animations,
      )
    : [];

  const textNodes = scopedAstNodes.filter((item) => item.type === 'text');
  const fillableNodes = scopedAstNodes.filter(
    (item) => item.type !== 'group' && item.type !== 'component-instance',
  );
  const instanceNodes = scopedAstNodes.filter(
    (item): item is ComponentInstanceNode => item.type === 'component-instance',
  );

  const ctx: NodeLogicFieldContext = {
    node,
    graph,
    scopedAstNodes,
    availableVariables,
    components,
    pages,
    themes,
    animations,
    stateMachines,
    onChangeTab,
    onUpdateNodeData,
    onToggleComponentNodeLogic,
    activeTransformPreviewNodeId,
    onToggleTransformPreview,
    targetNodeId,
    variableId,
    targetMode,
    pipelineChildId,
    astNodesById,
    componentsById,
    upstreamOrigins,
    upstreamOutputs,
    textNodes,
    fillableNodes,
    instanceNodes,
    transformModeByNodeId,
    setTransformModeByNodeId,
    collapsedSetLayerTargets,
    setCollapsedSetLayerTargets,
    collapsedSetLayerProps,
    setCollapsedSetLayerProps,
    liveTestState,
    runLiveProxyTest,
  };

  let rendered = null;
  if (node.type.startsWith('source.')) {
    rendered = renderSourceNodeFields(ctx);
  } else if (node.type.startsWith('event.')) {
    rendered = renderEventNodeFields(ctx);
  } else if (node.type.startsWith('state.')) {
    rendered = renderStateNodeFields(ctx);
  } else if (node.type.startsWith('logic.')) {
    rendered = renderLogicNodeFields(ctx);
  } else if (node.type.startsWith('action.')) {
    rendered = renderActionNodeFields(ctx);
  } else if (node.type.startsWith('flow.')) {
    rendered = renderFlowNodeFields(ctx);
  } else if (node.type.startsWith('network.')) {
    rendered = renderNetworkNodeFields(ctx);
  }

  if (rendered !== null) {
    return rendered;
  }

  return (
    <p class="nl-inspector-hint">
      Custom node type “{node.type}” is preserved safely inside this .flop v2 project.
    </p>
  );
}
