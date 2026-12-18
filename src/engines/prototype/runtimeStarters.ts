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
import { resolveLogicHoverPhase, SOURCE_ELEMENT_EVENT_PORT_TO_KIND } from './catalog';
import type {
  ExecutionQueueItem,
  IndexedGraph,
  LogicGlobalEventKind,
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

/**
 * Builds starters for viewport-wide events that have no target AST layer.
 * Component graph instances retain their own origin so inherited pipeline
 * targets stay scoped to the correct component instance.
 */
export function buildGlobalEventStarters(
  env: RuntimeStartersEnv,
  event: LogicGlobalEventKind,
  payload?: unknown,
): ExecutionQueueItem[] {
  const eventPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const starters: ExecutionQueueItem[] = [];
  for (const indexed of env.indexedGraphs) {
    const originRef = indexed.instanceId
      ? buildPipelineOriginRef(
          indexed.instanceId,
          env.astNodesById,
          env.componentsById,
          env.activeScopedAnimations,
          env.tokens,
        )
      : null;
    for (const node of indexed.graph.nodes) {
      if (event !== 'pointer-move' || node.type !== 'event.on-pointer-move') continue;
      starters.push({
        indexed,
        nodeId: node.id,
        context: createPipelineContext(env.nextExecutionId(event), event, originRef),
        initialStepPayload: { ...eventPayload },
      });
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
        resolveLogicHoverPhase(node.data.phase) !== 'leave'
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('hover'), 'hover-enter', originRef),
          initialStepPayload: {
            targetLayerId: nodeId,
            isHovered: true,
            ...(resolveLogicHoverPhase(node.data.phase) === 'both' ? { hoverMode: 'both' } : {}),
          },
        });
      } else if (
        event === 'hover-leave' &&
        node.type === 'event.on-hover' &&
        node.data.targetNodeId === nodeId &&
        resolveLogicHoverPhase(node.data.phase) !== 'enter'
      ) {
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('hover'), 'hover-leave', originRef),
          initialStepPayload: {
            targetLayerId: nodeId,
            isHovered: false,
            ...(resolveLogicHoverPhase(node.data.phase) === 'both' ? { hoverMode: 'both' } : {}),
          },
        });
      } else if (
        (event === 'input' || event.startsWith('input-')) &&
        node.type === 'event.on-input' &&
        node.data.targetNodeId === nodeId
      ) {
        const mode = String(node.data.mode ?? node.data.trigger ?? 'change');
        const requestedMode = event === 'input' ? 'change' : event.slice(6);
        if (event !== 'input' && requestedMode !== mode) continue;
        const eventPayload = payload && typeof payload === 'object'
          ? payload as Record<string, unknown>
          : { value: payload ?? '' };
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('input'), event === 'input' ? 'input' : event, originRef),
          initialStepPayload: { targetLayerId: nodeId, ...eventPayload },
        });
      } else if (
        (event === 'key-press' || event === 'key-down' || event === 'key-up') &&
        node.type === 'event.on-key-press'
      ) {
        const expectedCombo = typeof node.data.keyCombo === 'string' ? node.data.keyCombo.trim().toLowerCase() : '';
        const eventPayload = payload && typeof payload === 'object'
          ? payload as Record<string, unknown>
          : { key: payload ?? node.data.keyCombo ?? 'Enter' };
        const actualCombo = typeof eventPayload.key === 'string' ? eventPayload.key.trim().toLowerCase() : '';
        const direction = String(node.data.direction ?? node.data.phase ?? 'down');
        if (event !== 'key-press' && direction !== (event === 'key-up' ? 'up' : 'down')) continue;
        if (actualCombo && expectedCombo && actualCombo !== expectedCombo) continue;
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('key'), event === 'key-press' ? 'key-press' : event, originRef),
          initialStepPayload: eventPayload,
        });
      } else if (
        (event === 'drag' || event === 'drag-start' || event === 'drag-move' || event === 'drag-drop') &&
        node.type === 'event.on-drag' &&
        node.data.targetNodeId === nodeId
      ) {
        const phase = String(node.data.phase ?? 'start');
        const requestedPhase = event === 'drag' ? phase : event.slice(5);
        if (event !== 'drag' && requestedPhase !== phase) continue;
        const eventPayload = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('drag'), event === 'drag' ? 'drag' : event, originRef),
          initialStepPayload: { targetLayerId: nodeId, phase, ...eventPayload },
        });
      } else if (
        (event === 'scroll-view' || event === 'enter-view' || event === 'leave-view' || event === 'page-scroll') &&
        node.type === 'event.on-scroll-view' &&
        (node.data.mode === 'page-scroll' || node.data.targetNodeId === nodeId)
      ) {
        const mode = String(node.data.mode ?? node.data.trigger ?? 'enter-view');
        const matchesMode = event === 'scroll-view' ||
          (event === 'page-scroll' ? mode === 'page-scroll' : mode === event);
        if (!matchesMode) continue;
        starters.push({
          indexed,
          nodeId: node.id,
          context: createPipelineContext(env.nextExecutionId('scroll'), event, originRef),
          initialStepPayload: { targetLayerId: nodeId, ...(payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}) },
        });
      } else if (
        node.type === 'source.element' &&
        (node.data.targetNodeId === nodeId || (targetComponentId && node.data.componentId === targetComponentId))
      ) {
        const sourceEventPorts = Object.entries(SOURCE_ELEMENT_EVENT_PORT_TO_KIND)
          .filter(([, eventKind]) => eventKind === event)
          .map(([portId]) => portId);
        if (
          event === 'hover-leave' &&
          indexed.graph.connections.some((connection) =>
            connection.sourceNodeId === node.id && connection.sourcePortId === 'onHoverBoth',
          )
        ) {
          sourceEventPorts.push('onHoverBoth');
        }
        if (sourceEventPorts.length === 0) {
          const legacyPort = event === 'input' ? 'onChange' :
            event === 'key-press' ? 'onKeyDown' :
              event === 'drag' ? 'onDragStart' :
                event === 'scroll-view' ? 'onEnterView' : undefined;
          if (legacyPort) sourceEventPorts.push(legacyPort);
        }
        const eventPayload = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
        for (const sourceEventPort of sourceEventPorts) {
          starters.push({
            indexed,
            nodeId: node.id,
            outPortId: sourceEventPort,
            context: createPipelineContext(env.nextExecutionId('src-event'), event, originRef),
            initialStepPayload: {
              targetLayerId: nodeId,
              ...(event === 'hover-enter' || event === 'hover-leave'
                ? { isHovered: event === 'hover-enter', ...(sourceEventPort === 'onHoverBoth' ? { hoverMode: 'both' } : {}) }
                : {}),
              ...eventPayload,
            },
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
