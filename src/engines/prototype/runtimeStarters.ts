/**
 * Queue starter builders and outgoing-edge collector for Folio's prototype runtime.
 */

import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
} from '../../core/document/types';
import {
  buildPipelineOriginRef,
  createPipelineContext,
  resolveAstNodeById,
  type PipelineContext,
} from './pipeline';
import type {
  ExecutionQueueItem,
  IndexedGraph,
  LogicNodeEventKind,
} from './runtimeTypes';

export interface RuntimeStartersEnv {
  readonly indexedGraphs: readonly IndexedGraph[];
  readonly activePageId: string;
  readonly astNodesById: ReadonlyMap<string, DesignNode>;
  readonly componentsById: ReadonlyMap<string, ComponentDefinition>;
  readonly activeScopedAnimations: readonly AnimationClip[];
  readonly tokens: DesignTokenCollection;
  readonly nextExecutionId: (prefix: string) => string;
}

export function collectOutgoingForPort(
  indexed: IndexedGraph,
  nodeId: string,
  portId: string,
  nextCtx: PipelineContext,
): ExecutionQueueItem[] {
  const items: ExecutionQueueItem[] = [];
  const bakedEntry = indexed.compiledStepByNodeId.get(nodeId);
  if (bakedEntry) {
    const internalNext = bakedEntry.step.nextByPort[portId] ?? [];
    for (const edge of internalNext) {
      items.push({ indexed, nodeId: edge.targetNodeId, context: nextCtx });
    }
    const outgoingAll = indexed.outgoingBySource.get(`${nodeId}:${portId}`) ?? [];
    for (const conn of outgoingAll) {
      if (!bakedEntry.childSet.has(conn.targetNodeId)) {
        items.push({ indexed, nodeId: conn.targetNodeId, context: nextCtx });
      }
    }
    return items;
  }
  const connections = indexed.outgoingBySource.get(`${nodeId}:${portId}`) ?? [];
  for (const conn of connections) {
    items.push({ indexed, nodeId: conn.targetNodeId, context: nextCtx });
  }
  return items;
}

export function buildMountStarters(env: RuntimeStartersEnv): ExecutionQueueItem[] {
  const starters: ExecutionQueueItem[] = [];
  for (const indexed of env.indexedGraphs) {
    const mountOrigin = indexed.instanceId
      ? buildPipelineOriginRef(
          indexed.instanceId,
          env.astNodesById,
          env.componentsById,
          env.activeScopedAnimations,
          env.tokens,
        )
      : null;
    for (const node of indexed.graph.nodes) {
      if (node.type === 'event.on-page-load') {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('mount'), 'page-load', mountOrigin),
        });
      } else if (node.type === 'event.on-lifecycle' && (node.data.trigger === 'page-load' || !node.data.trigger)) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('lifecycle'), 'page-load', mountOrigin),
        });
      } else if (node.type === 'source.page' && node.data.pageId === env.activePageId) {
        starters.push({
          indexed,
          nodeId: node.id,
          outPortId: 'onLoad',
          context: createPipelineContext(env.nextExecutionId('page'), 'page-load', mountOrigin),
        });
      } else if (
        node.type === 'source.context' &&
        (node.data.contextKind === 'page' || !node.data.contextKind) &&
        (!node.data.pageId || node.data.pageId === env.activePageId)
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          outPortId: 'onLoad',
          context: createPipelineContext(env.nextExecutionId('context'), 'page-load', mountOrigin),
        });
      } else if (node.type === 'source.external') {
        starters.push({
          indexed,
          nodeId: node.id,
          outPortId: 'onReady',
          context: createPipelineContext(env.nextExecutionId('external'), 'page-load', mountOrigin),
        });
      }
    }
  }
  return starters;
}

export function buildNodeEventStarters(
  env: RuntimeStartersEnv,
  nodeId: string,
  event: LogicNodeEventKind,
  payload?: unknown,
): ExecutionQueueItem[] {
  const targetAstNode = resolveAstNodeById(nodeId, env.astNodesById, env.componentsById, env.tokens);
  const targetComponentId =
    targetAstNode && targetAstNode.type === 'component-instance'
      ? targetAstNode.componentId
      : null;
  const originRef = buildPipelineOriginRef(
    nodeId,
    env.astNodesById,
    env.componentsById,
    env.activeScopedAnimations,
    env.tokens,
  );
  const starters: ExecutionQueueItem[] = [];
  for (const indexed of env.indexedGraphs) {
    for (const node of indexed.graph.nodes) {
      if (
        (event === 'click' || event === 'double-click' || event === 'click-outside') &&
        node.type === 'event.on-click' &&
        node.data.targetNodeId === nodeId &&
        String(node.data.mode ?? 'click') === event
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId(event), event, originRef),
          initialStepPayload: { targetLayerId: nodeId, mode: event },
        });
      } else if (
        event === 'hover-enter' &&
        node.type === 'event.on-hover' &&
        node.data.targetNodeId === nodeId &&
        (node.data.phase === undefined || node.data.phase === 'enter')
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('hover'), 'hover-enter', originRef),
          initialStepPayload: { targetLayerId: nodeId, isHovered: true },
        });
      } else if (
        event === 'hover-leave' &&
        node.type === 'event.on-hover' &&
        node.data.targetNodeId === nodeId &&
        node.data.phase === 'leave'
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('hover'), 'hover-leave', originRef),
          initialStepPayload: { targetLayerId: nodeId, isHovered: false },
        });
      } else if (event === 'input' && node.type === 'event.on-input' && node.data.targetNodeId === nodeId) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('input'), 'input', originRef),
          initialStepPayload: { targetLayerId: nodeId, value: payload ?? '' },
        });
      } else if (event === 'key-press' && node.type === 'event.on-key-press') {
        const expectedCombo = typeof node.data.keyCombo === 'string' ? node.data.keyCombo.trim().toLowerCase() : '';
        const actualCombo = typeof payload === 'string' ? payload.trim().toLowerCase() : '';
        if (actualCombo && expectedCombo && actualCombo !== expectedCombo) continue;
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('key'), 'key-press', originRef),
          initialStepPayload: { key: payload ?? node.data.keyCombo ?? 'Enter' },
        });
      } else if (event === 'drag' && node.type === 'event.on-drag' && node.data.targetNodeId === nodeId) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('drag'), 'drag', originRef),
          initialStepPayload: { targetLayerId: nodeId, phase: String(node.data.phase ?? 'start') },
        });
      } else if (
        event === 'scroll-view' &&
        node.type === 'event.on-scroll-view' &&
        (node.data.mode === 'page-scroll' || node.data.targetNodeId === nodeId)
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('scroll'), 'scroll-view', originRef),
          initialStepPayload: { progress: typeof payload === 'number' ? payload : 1 },
        });
      } else if (
        node.type === 'source.element' &&
        (node.data.targetNodeId === nodeId || (targetComponentId && node.data.componentId === targetComponentId))
      ) {
        if (event === 'click') {
          starters.push({
            indexed,
            nodeId: node.id,
            outPortId: 'onClick',
            context: createPipelineContext(env.nextExecutionId('src-click'), 'click', originRef),
          });
        } else if (event === 'hover-enter') {
          starters.push({
            indexed,
            nodeId: node.id,
            outPortId: 'onHover',
            context: createPipelineContext(env.nextExecutionId('src-hover'), 'hover-enter', originRef),
          });
        }
      } else if (
        node.type === 'source.component' &&
        (typeof node.data.targetNodeId === 'string' && node.data.targetNodeId.trim().length > 0
          ? node.data.targetNodeId.trim() === nodeId
          : ((targetComponentId && node.data.componentId === targetComponentId) || node.data.componentId === nodeId))
      ) {
        if (event === 'click') {
          starters.push({
            indexed,
            nodeId: node.id,
            outPortId: 'onClick',
            context: createPipelineContext(env.nextExecutionId('comp-click'), 'click', originRef),
          });
        } else if (event === 'hover-enter') {
          starters.push({
            indexed,
            nodeId: node.id,
            outPortId: 'onHover',
            context: createPipelineContext(env.nextExecutionId('comp-hover'), 'hover-enter', originRef),
          });
        }
      }
    }
  }
  return starters;
}
