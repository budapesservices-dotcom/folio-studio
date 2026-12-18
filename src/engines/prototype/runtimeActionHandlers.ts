/**
 * Node step execution handlers for Folio's deterministic headless prototype runtime.
 */

import { isSafeCssColorValue } from '../../core/document/tokens';
import type {
  ComponentDefinition,
  FolioPage,
  FolioProject,
  LogicNode,
  LogicValueType,
  LogicVariableValue,
} from '../../core/document/types';
import { resolveAnimationClipInContext } from '../animation/clipResolver';
import { sanitizeHref } from '../codegen/sanitize';
import {
  clonePipelineContextWithStep,
  getNodeTargetMode,
  getPrivateToggleMemoryKey,
  resolveAstNodeById,
  resolvePipelineTargetLayerId,
  type PipelineContext,
  type PipelineStepOutput,
} from './pipeline';
import {
  hasDynamicInput,
  resolveInputValue,
  type RuntimeDataEvalContext,
} from './runtimeDataEvaluator';
import {
  executeSetLayerNodeAction,
  type SetLayerActionEnv,
} from './runtimeSetLayerAction';
import { collectOutgoingForPort } from './runtimeStarters';
import type {
  CachedExternalData,
  CachedHttpResponse,
  DispatchExecutionContext,
  ExecutionQueueItem,
  IndexedGraph,
  PendingLiveHttpJob,
  PrototypeStateMachineCommand,
  PrototypeToastNotice,
  RuntimeMemoryStorage,
} from './runtimeTypes';
import {
  applyListRemove,
  coerceVariableValue,
  parseGraphSafeHeaders,
  parseListValue,
  parseObjectValue,
  resolveEndpointWithBaseUrl,
  resolveExternalSourceUrl,
  setNestedField,
} from './runtimeValueUtils';

export interface RuntimeStepEnv extends SetLayerActionEnv {
  readonly project: FolioProject;
  readonly targetComponent: ComponentDefinition | undefined;
  readonly pagesByRoute: ReadonlyMap<string, FolioPage>;
  readonly themeIds: ReadonlySet<string>;
  readonly activePageId: string;
  readonly activeScopeKind: 'page' | 'component';
  readonly variableTypes: ReadonlyMap<string, LogicValueType>;
  readonly variableInitialValues: ReadonlyMap<string, LogicVariableValue>;
  readonly variables: Record<string, LogicVariableValue>;
  readonly privateMemory: Record<string, boolean>;
  readonly memoryStorage: RuntimeMemoryStorage;
  readonly playedAnimations: string[];
  readonly stateMachineCommands: PrototypeStateMachineCommand[];
  readonly toasts: PrototypeToastNotice[];
  readonly latestHttpResponses: Map<string, CachedHttpResponse>;
  readonly latestExternalData: Map<string, CachedExternalData>;
  readonly writePersistedVariable: (variableId: string, value: LogicVariableValue) => void;
  readonly recomputeComputedVariables: (
    onChanged?: (variableId: string, nextValue: LogicVariableValue) => void,
  ) => void;
  readonly setActiveRoute: (route: string) => void;
  readonly setActiveThemeId: (themeId: string) => void;
  readonly loadPageContext: (page: FolioPage, preserveVariables: boolean) => void;
  readonly runExecutionQueue: (
    initialQueue: ExecutionQueueItem[],
    pendingAsyncJobs?: PendingLiveHttpJob[],
    sharedDispatch?: DispatchExecutionContext,
  ) => void;
}

export function executeLogicStepNode(
  env: RuntimeStepEnv,
  next: ExecutionQueueItem,
  node: LogicNode,
  ctx: PipelineContext,
  visiting: Set<string>,
  dispatch: DispatchExecutionContext,
  totalSteps: number,
  pendingAsyncJobs: PendingLiveHttpJob[] | undefined,
  enqueueOutgoing: (indexed: IndexedGraph, nodeId: string, portId: string, nextContext: PipelineContext) => void,
  enqueueStateChangeListeners: (variableId: string, nextValue: LogicVariableValue) => void,
): void {
  const evalCtx: RuntimeDataEvalContext = env.dataEvalCtx;

  switch (node.type) {
    case 'source.page':
    case 'source.component':
    case 'source.element':
    case 'source.context': {
      const defaultPort =
        node.type === 'source.page' || node.type === 'source.context'
          ? 'onLoad'
          : 'onClick';
      const outPort = next.outPortId ?? defaultPort;
      const stepPayload: PipelineStepOutput = {
        ...(next.initialStepPayload ?? {}),
        ...(ctx.origin
          ? {
              targetLayerId: ctx.origin.layerId,
              originName: ctx.origin.name,
              originType: ctx.origin.type,
              ...(ctx.origin.children ? { childCount: ctx.origin.children.length } : {}),
            }
          : {}),
        port: outPort,
      };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Triggered ${node.type}.${outPort}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, outPort, nextCtx);
      break;
    }

    case 'source.external': {
      const isLiveExternal = node.data.executionMode === 'live';
      const netSettings = next.indexed.graph.networkSettings;
      const resolvedUrl = resolveExternalSourceUrl(node, netSettings?.baseUrl);
      if (isLiveExternal) {
        if (pendingAsyncJobs) {
          const safeHeaders = parseGraphSafeHeaders(netSettings?.globalHeaders);
          const authSecretRef =
            node.data.useAuth && netSettings?.authSecretRef ? netSettings.authSecretRef : undefined;
          env.trace.push({
            step: totalSteps,
            graphId: next.indexed.graph.id,
            nodeId: node.id,
            nodeType: node.type,
            detail: `External Data live fetch queued: GET ${resolvedUrl}`,
            originLayerId: ctx.origin?.layerId ?? null,
            payload: { url: resolvedUrl, mode: 'live' },
          });
          pendingAsyncJobs.push({
            kind: 'source.external',
            indexed: next.indexed,
            node,
            ctx,
            request: {
              url: resolvedUrl,
              method: 'GET',
              ...(safeHeaders ? { headers: safeHeaders } : {}),
              ...(authSecretRef ? { authSecretRef } : {}),
            },
          });
        } else {
          env.warnings.push(
            `External Data node "${node.id}" is in live mode; use mountAsync() for live HTTP requests.`,
          );
          env.trace.push({
            step: totalSteps,
            graphId: next.indexed.graph.id,
            nodeId: node.id,
            nodeType: node.type,
            detail: `External Data live fetch skipped in synchronous mount (use mountAsync): ${resolvedUrl}`,
            originLayerId: ctx.origin?.layerId ?? null,
            payload: { url: resolvedUrl, mode: 'live', skipped: true },
          });
        }
        break;
      }
      const outPort = next.outPortId ?? 'onReady';
      const stepPayload: PipelineStepOutput = {
        ...(next.initialStepPayload ?? {}),
        data: [],
        count: 0,
        port: outPort,
      };
      env.latestExternalData.set(node.id, { data: [], count: 0, status: 200, ok: true });
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Triggered source.external.${outPort} (simulated)`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, outPort, nextCtx);
      break;
    }

    case 'source.theme':
      break;

    case 'event.on-click':
    case 'event.on-hover':
    case 'event.on-input':
    case 'event.on-key-press':
    case 'event.on-drag':
    case 'event.on-pointer-move':
    case 'event.on-scroll-view':
    case 'event.on-lifecycle':
    case 'event.on-page-load':
    case 'event.on-state-change': {
      const stepPayload: PipelineStepOutput = {
        ...(next.initialStepPayload ?? {}),
        ...(ctx.origin
          ? {
              targetLayerId: ctx.origin.layerId,
              originName: ctx.origin.name,
              originType: ctx.origin.type,
              ...(ctx.origin.children ? { childCount: ctx.origin.children.length } : {}),
            }
          : {}),
      };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Triggered ${node.type}${ctx.origin ? ` (${ctx.origin.name})` : ''}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'exec', nextCtx);
      break;
    }

    case 'state.set': {
      const variableId = typeof node.data.variableId === 'string' ? node.data.variableId : '';
      const expectedType = env.variableTypes.get(variableId);
      if (!expectedType) {
        env.warnings.push(`Set State "${node.id}" references undeclared variable "${variableId}".`);
        break;
      }
      const rawVal = resolveInputValue(evalCtx, next.indexed, node, 'value', node.data.value ?? null, visiting, ctx, 'pipelineRef');
      const prevVal = env.variables[variableId];
      const coerced = coerceVariableValue(rawVal, expectedType, prevVal);
      env.variables[variableId] = coerced;
      env.writePersistedVariable(variableId, coerced);
      env.recomputeComputedVariables((cId, cVal) => enqueueStateChangeListeners(cId, cVal));
      const stepPayload: PipelineStepOutput = { variableId, value: coerced, previous: prevVal };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set ${variableId} = ${JSON.stringify(coerced)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      if (coerced !== prevVal) enqueueStateChangeListeners(variableId, coerced);
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'state.toggle': {
      const variableId = typeof node.data.variableId === 'string' ? node.data.variableId.trim() : '';
      if (!variableId) {
        // Node-owned, target-bound private boolean memory (Anti-Amnesia + Baked Frame + Component Instance isolation)
        const ownerFrame = next.indexed.bakedFrameByNodeId.get(node.id);
        const memoryKey = getPrivateToggleMemoryKey(node.id, ctx.origin, ownerFrame?.id, next.indexed.instanceId);
        const initialBool = Boolean(node.data.initialValue);
        const prevVal = Object.prototype.hasOwnProperty.call(env.privateMemory, memoryKey)
          ? env.privateMemory[memoryKey]
          : initialBool;
        const nextVal = !prevVal;
        env.privateMemory[memoryKey] = nextVal;
        const stepPayload: PipelineStepOutput = {
          value: nextVal,
          previous: prevVal,
          memoryKey,
        };
        const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `Toggled private (${ctx.origin?.name ?? 'default'}) -> ${String(nextVal)}`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: { value: nextVal, previous: prevVal },
        });
        enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
        break;
      }

      if (env.variableTypes.get(variableId) !== 'boolean') {
        env.warnings.push(`Toggle State "${node.id}" requires a boolean variable ("${variableId}").`);
        break;
      }
      const prevVal = Boolean(env.variables[variableId]);
      const nextVal = !prevVal;
      env.variables[variableId] = nextVal;
      env.writePersistedVariable(variableId, nextVal);
      env.recomputeComputedVariables((cId, cVal) => enqueueStateChangeListeners(cId, cVal));
      const stepPayload: PipelineStepOutput = { value: nextVal, previous: prevVal, variableId };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Toggled ${variableId} -> ${String(nextVal)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { value: nextVal, previous: prevVal },
      });
      enqueueStateChangeListeners(variableId, nextVal);
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'state.increment': {
      const variableId = typeof node.data.variableId === 'string' ? node.data.variableId : '';
      if (env.variableTypes.get(variableId) !== 'number') {
        env.warnings.push(`Increment State "${node.id}" requires a number variable ("${variableId}").`);
        break;
      }
      const rawStep = resolveInputValue(evalCtx, next.indexed, node, 'step', node.data.step ?? 1, visiting, ctx);
      const step = typeof rawStep === 'number' && Number.isFinite(rawStep) ? rawStep : 1;
      const prevVal = typeof env.variables[variableId] === 'number' ? (env.variables[variableId] as number) : 0;
      let nextVal = prevVal + step;
      if (typeof node.data.min === 'number' && Number.isFinite(node.data.min)) nextVal = Math.max(node.data.min, nextVal);
      if (typeof node.data.max === 'number' && Number.isFinite(node.data.max)) nextVal = Math.min(node.data.max, nextVal);
      env.variables[variableId] = nextVal;
      env.writePersistedVariable(variableId, nextVal);
      env.recomputeComputedVariables((cId, cVal) => enqueueStateChangeListeners(cId, cVal));
      const stepPayload: PipelineStepOutput = { variableId, value: nextVal, previous: prevVal };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Incremented ${variableId} -> ${String(nextVal)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { value: nextVal, previous: prevVal },
      });
      if (nextVal !== prevVal) enqueueStateChangeListeners(variableId, nextVal);
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'state.update': {
      const variableId = typeof node.data.variableId === 'string' ? node.data.variableId : '';
      const expectedType = env.variableTypes.get(variableId);
      if (!expectedType) {
        env.warnings.push(`Update State "${node.id}" references undeclared variable "${variableId}".`);
        break;
      }
      const op = String(node.data.operation ?? 'set');
      const prevVal = env.variables[variableId];
      const incomingVal = resolveInputValue(evalCtx, next.indexed, node, 'value', node.data.value ?? null, visiting, ctx, 'pipelineRef');
      let nextVal: LogicVariableValue = prevVal;

      if (op === 'reset') {
        nextVal = env.variableInitialValues.get(variableId) ?? prevVal;
      } else if (op === 'increment' && expectedType === 'number') {
        const rawStep = resolveInputValue(evalCtx, next.indexed, node, 'step', node.data.step ?? 1, visiting, ctx);
        const step = Number(rawStep ?? 1);
        const prevNum = typeof prevVal === 'number' ? prevVal : 0;
        let computed = prevNum + (Number.isFinite(step) ? step : 1);
        if (typeof node.data.min === 'number' && Number.isFinite(node.data.min)) computed = Math.max(node.data.min, computed);
        if (typeof node.data.max === 'number' && Number.isFinite(node.data.max)) computed = Math.min(node.data.max, computed);
        nextVal = computed;
      } else if (op === 'push' && expectedType === 'list') {
        nextVal = [...parseListValue(prevVal), incomingVal];
      } else if (op === 'remove' && expectedType === 'list') {
        const list = parseListValue(prevVal);
        const removed = applyListRemove(list, incomingVal, node.data.removeMode);
        nextVal = removed.changed ? removed.next : (Array.isArray(prevVal) ? prevVal : list);
      } else if (op === 'set-property' && expectedType === 'object') {
        const path = typeof node.data.propertyPath === 'string' ? node.data.propertyPath : '';
        nextVal = setNestedField(parseObjectValue(prevVal), path, incomingVal);
      } else if (op === 'cycle') {
        const items = String(node.data.cycleValues ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (items.length > 0) {
          const curIdx = items.findIndex((item) => item === String(prevVal));
          const rawNext = items[(curIdx + 1) % items.length];
          nextVal = coerceVariableValue(rawNext, expectedType, prevVal);
        }
      } else {
        nextVal = coerceVariableValue(incomingVal, expectedType, prevVal);
      }

      env.variables[variableId] = nextVal;
      env.writePersistedVariable(variableId, nextVal);
      env.recomputeComputedVariables((cId, cVal) => enqueueStateChangeListeners(cId, cVal));
      const stepPayload: PipelineStepOutput = { variableId, operation: op, value: nextVal, previous: prevVal };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Update(${op}) ${variableId} -> ${JSON.stringify(nextVal)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { value: nextVal, operation: op },
      });
      if (nextVal !== prevVal) enqueueStateChangeListeners(variableId, nextVal);
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'logic.branch': {
      const mode = String(node.data.mode ?? 'if-else');
      let outPort = 'false';
      let condBool = false;
      if (mode === 'switch-case') {
        const matchVal = String(resolveInputValue(evalCtx, next.indexed, node, 'value', '', visiting, ctx, 'pipelineRef') ?? '');
        if (matchVal === String(node.data.caseA ?? '')) {
          outPort = 'true';
          condBool = true;
        } else if (matchVal === String(node.data.caseB ?? '')) {
          outPort = 'elseIf';
          condBool = true;
        } else {
          outPort = 'false';
          condBool = false;
        }
      } else {
        const condRaw = resolveInputValue(evalCtx, next.indexed, node, 'condition', Boolean(node.data.condition), visiting, ctx, 'pipelineRef');
        condBool = Boolean(condRaw);
        if (condBool) {
          outPort = 'true';
        } else if (mode === 'else-if' && Boolean(node.data.elseIfCondition)) {
          outPort = 'elseIf';
        } else {
          outPort = 'false';
        }
      }
      const stepPayload: PipelineStepOutput = { matchedBranch: outPort, condition: condBool, mode };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Branch (${mode}) -> ${outPort}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { matchedBranch: outPort, condition: condBool },
      });
      enqueueOutgoing(next.indexed, node.id, outPort, nextCtx);
      break;
    }

    case 'action.set-layer': {
      executeSetLayerNodeAction(env, next, node, ctx, visiting, dispatch, totalSteps, enqueueOutgoing);
      break;
    }

    case 'action.set-visible': {
      const targetNodeId = resolvePipelineTargetLayerId(node, ctx);
      const astNode = resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens);
      if (!astNode) {
        env.warnings.push(`Set Visible "${node.id}" target node "${targetNodeId}" not found.`);
        break;
      }
      const incomingConnected = hasDynamicInput(next.indexed, node, 'visible', ctx, 'pipelineRef');
      let nextVisible: boolean;
      if (incomingConnected) {
        nextVisible = Boolean(resolveInputValue(evalCtx, next.indexed, node, 'visible', true, visiting, ctx, 'pipelineRef'));
      } else {
        const mode = String(node.data.mode ?? 'toggle');
        const effectiveAst = env.resolveEffectiveAstNodeById(targetNodeId);
        const currentVisible = env.getEffectiveNodeOverride(targetNodeId)?.visible ?? effectiveAst?.visible ?? astNode.visible;
        nextVisible = mode === 'show' ? true : mode === 'hide' ? false : !currentVisible;
      }
      env.ensureNodeOverride(targetNodeId).visible = nextVisible;
      const stepPayload: PipelineStepOutput = { targetNodeId, targetName: astNode.name, visible: nextVisible };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set visible(${targetNodeId}) = ${String(nextVisible)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { target: astNode.name, visible: nextVisible },
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.set-text': {
      const targetNodeId = resolvePipelineTargetLayerId(node, ctx);
      const astNode = resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens);
      if (!astNode || astNode.type !== 'text') {
        env.warnings.push(`Set Text "${node.id}" target text node "${targetNodeId}" not found.`);
        break;
      }
      const rawText = resolveInputValue(evalCtx, next.indexed, node, 'text', node.data.text ?? '', visiting, ctx, 'pipelineRef');
      const nextText = rawText === null || rawText === undefined ? '' : String(rawText);
      env.ensureNodeOverride(targetNodeId).text = nextText;
      const stepPayload: PipelineStepOutput = { targetNodeId, targetName: astNode.name, text: nextText };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set text(${targetNodeId}) = ${JSON.stringify(nextText)}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { target: astNode.name, text: nextText },
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.set-fill': {
      const targetNodeId = resolvePipelineTargetLayerId(node, ctx);
      const astNode = resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens);
      if (!astNode || astNode.type === 'group' || astNode.type === 'component-instance') {
        env.warnings.push(`Set Fill "${node.id}" target node "${targetNodeId}" does not support fill.`);
        break;
      }
      const rawFill = resolveInputValue(evalCtx, next.indexed, node, 'fill', node.data.fill ?? '', visiting, ctx, 'pipelineRef');
      const nextFill = typeof rawFill === 'string' ? rawFill.trim() : '';
      if (!isSafeCssColorValue(nextFill)) {
        env.warnings.push(`Set Fill "${node.id}" blocked unsafe CSS color value.`);
        break;
      }
      env.ensureNodeOverride(targetNodeId).fill = nextFill;
      const stepPayload: PipelineStepOutput = { targetNodeId, targetName: astNode.name, fill: nextFill };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set fill(${targetNodeId}) = ${nextFill}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { target: astNode.name, fill: nextFill },
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.set-variant': {
      let targetNodeId = resolvePipelineTargetLayerId(node, ctx);
      let astNode = resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens);
      const rawTargetId = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
      const nodeTargetMode = getNodeTargetMode(node);

      // Component Master simulator mode: allow Set Variant targeting "This Component"
      // (empty targetNodeId, targetComponent.id, or pipeline from an internal child layer).
      const isMasterSelfTarget = Boolean(
        env.targetComponent
        && (!astNode || astNode.type !== 'component-instance')
        && (
          (nodeTargetMode !== 'pipeline' && (!rawTargetId || rawTargetId === env.targetComponent.id))
          || nodeTargetMode === 'pipeline'
        ),
      );

      if (isMasterSelfTarget && env.targetComponent) {
        const axisId = typeof node.data.axisId === 'string' ? node.data.axisId : '';
        const rawOpt = resolveInputValue(evalCtx, next.indexed, node, 'optionId', node.data.optionId ?? '', visiting, ctx, 'pipelineRef');
        const optionId = typeof rawOpt === 'string' ? rawOpt : '';
        const axis = env.targetComponent.variants?.find((item) => item.id === axisId);
        if (!axis || !axis.options.some((opt) => opt.id === optionId)) {
          env.warnings.push(`Set Variant "${node.id}" invalid axis "${axisId}" or option "${optionId}".`);
          break;
        }
        const selfOverride = env.ensureNodeOverride(env.targetComponent.id);
        const nextVariantSelection: Record<string, string> = {
          ...(selfOverride.variantSelection ?? {}),
          [axisId]: optionId,
        };
        selfOverride.variantSelection = nextVariantSelection;

        // Variant-derived child overrides are resolved cleanly on read/snapshot via
        // `computeMasterEffectiveNodeOverrides` so `Set Variant` never clobbers
        // explicit `Set Layer` overrides regardless of Branch execution order.
        const stepPayload: PipelineStepOutput = { targetNodeId: env.targetComponent.id, axisId, optionId };
        const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `Set variant(${env.targetComponent.id}, ${axisId}) = ${optionId}`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: stepPayload,
        });
        enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
        break;
      }

      if (
        (!astNode || astNode.type !== 'component-instance')
        && nodeTargetMode === 'pipeline'
        && ctx.origin?.instanceId
      ) {
        const owningAst = resolveAstNodeById(ctx.origin.instanceId, env.astNodesById, env.componentsById, env.tokens);
        if (owningAst && owningAst.type === 'component-instance') {
          targetNodeId = ctx.origin.instanceId;
          astNode = owningAst;
        }
      }
      if (!astNode || astNode.type !== 'component-instance') {
        env.warnings.push(`Set Variant "${node.id}" target "${targetNodeId}" is not a component instance.`);
        break;
      }
      const master = env.componentsById.get(astNode.componentId);
      const axisId = typeof node.data.axisId === 'string' ? node.data.axisId : '';
      const rawOpt = resolveInputValue(evalCtx, next.indexed, node, 'optionId', node.data.optionId ?? '', visiting, ctx, 'pipelineRef');
      const optionId = typeof rawOpt === 'string' ? rawOpt : '';
      const axis = master?.variants?.find((item) => item.id === axisId);
      if (!axis || !axis.options.some((opt) => opt.id === optionId)) {
        env.warnings.push(`Set Variant "${node.id}" invalid axis "${axisId}" or option "${optionId}".`);
        break;
      }
      const targetOverride = env.ensureNodeOverride(targetNodeId);
      targetOverride.variantSelection = {
        ...(targetOverride.variantSelection ?? {}),
        [axisId]: optionId,
      };
      const stepPayload: PipelineStepOutput = { targetNodeId, axisId, optionId };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set variant(${targetNodeId}, ${axisId}) = ${optionId}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.navigate': {
      const mode = String(node.data.mode ?? 'internal');
      if (mode === 'back' || mode === 'forward' || mode === 'reload' || mode === 'scroll-to' || mode === 'url-params') {
        const scrollTargetId = mode === 'scroll-to' ? resolvePipelineTargetLayerId(node, ctx) : '';
        const stepPayload: PipelineStepOutput = { mode, ...(scrollTargetId ? { targetNodeId: scrollTargetId } : {}) };
        const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `Navigate (${mode})`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: stepPayload,
        });
        enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
        break;
      }
      const resolvedRoute = resolveInputValue(evalCtx, next.indexed, node, 'route', node.data.route ?? '', visiting, ctx, 'pipelineRef');
      const rawRoute = typeof resolvedRoute === 'string' ? resolvedRoute.trim() : '';
      const safeHref = sanitizeHref(rawRoute);
      if (!safeHref) {
        env.warnings.push(`Navigate "${node.id}" blocked unsafe URL.`);
        break;
      }
      env.setActiveRoute(safeHref);
      const matchingPage = env.pagesByRoute.get(safeHref);
      if (matchingPage && matchingPage.id !== env.activePageId) {
        env.loadPageContext(matchingPage, true);
      }
      const stepPayload: PipelineStepOutput = { mode, route: safeHref };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Navigate -> ${safeHref}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.overlay-toast': {
      const mode = String(node.data.mode ?? 'show-toast');
      const targetNodeId = resolvePipelineTargetLayerId(node, ctx);
      let stepPayload: PipelineStepOutput = { mode };
      if (mode === 'show-toast') {
        const msg = String(resolveInputValue(evalCtx, next.indexed, node, 'message', node.data.message ?? '', visiting, ctx, 'pipelineRef') ?? '');
        const tone = String(node.data.tone ?? 'info');
        env.toasts.push({ message: msg, tone });
        stepPayload = { mode, tone, message: msg };
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `Toast(${tone}): ${msg}`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: { tone, message: msg },
        });
      } else if (targetNodeId && resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens)) {
        const open = mode === 'open-modal' || mode === 'open-drawer';
        env.ensureNodeOverride(targetNodeId).visible = open;
        stepPayload = { mode, targetNodeId, visible: open };
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `${mode}(${targetNodeId})`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: stepPayload,
        });
      }
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.system-form': {
      const sysAction = String(node.data.action ?? 'set-theme');
      let stepPayload: PipelineStepOutput = { action: sysAction };
      if (sysAction === 'set-theme') {
        const rawTheme = resolveInputValue(evalCtx, next.indexed, node, 'value', node.data.themeId ?? '', visiting, ctx, 'pipelineRef');
        const themeId = typeof rawTheme === 'string' ? rawTheme.trim() : '';
        if (!themeId || !env.themeIds.has(themeId)) {
          env.warnings.push(`System & Form "${node.id}" references unknown theme "${themeId}".`);
          break;
        }
        env.setActiveThemeId(themeId);
        stepPayload = { action: sysAction, themeId };
      } else if (
        sysAction === 'storage' ||
        sysAction === 'storage.set' ||
        sysAction === 'storage-set' ||
        sysAction === 'storage.write'
      ) {
        const storageKey = typeof node.data.storageKey === 'string' ? node.data.storageKey.trim() : '';
        const storageScope = node.data.storageScope === 'session' ? 'session' : 'local';
        const rawVal = resolveInputValue(evalCtx, next.indexed, node, 'value', node.data.value ?? '', visiting, ctx, 'pipelineRef');
        const serialized = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal ?? '');
        if (storageKey) {
          env.memoryStorage[storageScope].set(storageKey, serialized);
        }
        stepPayload = {
          action: sysAction,
          storageKey,
          storageScope,
          value: rawVal,
          storageMode: 'memory',
        };
      } else if (sysAction === 'storage.get' || sysAction === 'storage-get' || sysAction === 'storage.read') {
        const storageKey = typeof node.data.storageKey === 'string' ? node.data.storageKey.trim() : '';
        const storageScope = node.data.storageScope === 'session' ? 'session' : 'local';
        const found = Boolean(storageKey && env.memoryStorage[storageScope].has(storageKey));
        const readVal = found ? env.memoryStorage[storageScope].get(storageKey)! : (node.data.value ?? '');
        stepPayload = {
          action: sysAction,
          storageKey,
          storageScope,
          value: readVal,
          found,
        };
      } else if (sysAction === 'storage.remove' || sysAction === 'storage-remove' || sysAction === 'storage.delete') {
        const storageKey = typeof node.data.storageKey === 'string' ? node.data.storageKey.trim() : '';
        const storageScope = node.data.storageScope === 'session' ? 'session' : 'local';
        if (storageKey) env.memoryStorage[storageScope].delete(storageKey);
        stepPayload = { action: sysAction, storageKey, storageScope, removed: true };
      } else if (sysAction === 'storage.clear' || sysAction === 'storage-clear') {
        const storageScope = node.data.storageScope === 'session' ? 'session' : 'local';
        env.memoryStorage[storageScope].clear();
        stepPayload = { action: sysAction, storageScope, cleared: true };
      }
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `System & Form (${sysAction})`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.set-theme': {
      const rawTheme = resolveInputValue(evalCtx, next.indexed, node, 'themeId', node.data.themeId ?? '', visiting, ctx, 'pipelineRef');
      const themeId = typeof rawTheme === 'string' ? rawTheme.trim() : '';
      if (!themeId || !env.themeIds.has(themeId)) {
        env.warnings.push(`Set Theme "${node.id}" references unknown theme "${themeId}".`);
        break;
      }
      env.setActiveThemeId(themeId);
      const stepPayload: PipelineStepOutput = { themeId };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Set theme -> ${themeId}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'action.media-animation':
    case 'action.play-animation': {
      if (node.type === 'action.media-animation' && String(node.data.targetKind ?? 'animation') === 'state-machine') {
        const smActionRaw = String(node.data.stateMachineAction ?? 'set-param');
        const smAction: 'set-param' | 'fire-trigger' | 'reset' =
          smActionRaw === 'fire-trigger' || smActionRaw === 'reset' ? smActionRaw : 'set-param';
        const machineId = typeof node.data.stateMachineId === 'string' ? node.data.stateMachineId.trim() : '';
        const parameterId = typeof node.data.stateMachineParameterId === 'string' ? node.data.stateMachineParameterId.trim() : '';
        const explicitTargetId = resolvePipelineTargetLayerId(node, ctx);
        const resolvedInstanceId = next.indexed.instanceId || (explicitTargetId || undefined);
        const rawVal =
          smAction === 'set-param'
            ? resolveInputValue(evalCtx, next.indexed, node, 'value', node.data.stateMachineValue ?? '', visiting, ctx, 'pipelineRef')
            : undefined;
        const smCommand: PrototypeStateMachineCommand = {
          scope: resolvedInstanceId || env.activeScopeKind === 'component' ? 'component' : 'page',
          ...(resolvedInstanceId ? { instanceId: resolvedInstanceId } : {}),
          machineId,
          action: smAction,
          ...(parameterId ? { parameterId } : {}),
          ...(smAction === 'set-param' ? { value: rawVal } : {}),
        };
        env.stateMachineCommands.push(smCommand);
        const stepPayload: PipelineStepOutput = {
          targetKind: 'state-machine',
          machineId,
          action: smAction,
          ...(resolvedInstanceId ? { instanceId: resolvedInstanceId } : {}),
          ...(parameterId ? { parameterId } : {}),
          ...(smAction === 'set-param' ? { value: rawVal as string | number | boolean | null | undefined } : {}),
        };
        const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `State Machine ${smAction}${machineId ? ` (${machineId})` : ''}${parameterId ? ` -> ${parameterId}` : ''}`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: stepPayload,
        });
        enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
        break;
      }
      const command = node.type === 'action.media-animation' ? String(node.data.command ?? 'play') : 'play';
      const explicitClipId = typeof node.data.clipId === 'string' ? node.data.clipId.trim() : '';
      const clipId =
        explicitClipId
        || (getNodeTargetMode(node) === 'pipeline' ? (ctx.origin?.animationIds[0] ?? '') : '');
      const targetId = resolvePipelineTargetLayerId(node, ctx);
      const resolvedClip = clipId
        ? resolveAnimationClipInContext(
            env.project,
            clipId,
            env.activeScopeKind === 'component'
              ? { scope: 'component', componentId: env.activePageId }
              : {
                  scope: 'page',
                  pageId: env.activePageId,
                  instanceId: next.indexed.instanceId,
                  targetNodeId: targetId || undefined,
                },
          ).resolved
        : null;
      const clip = resolvedClip?.clip;
      if (clip && (command === 'play' || command === 'reverse')) {
        env.playedAnimations.push(resolvedClip.scopedClipId);
      } else if (node.type === 'action.play-animation' && !clip) {
        env.warnings.push(`Play Animation "${node.id}" references unknown clip "${clipId}".`);
        break;
      }
      const stepPayload: PipelineStepOutput = {
        command,
        ...(clip ? { clipId: resolvedClip.scopedClipId, clipName: clip.name } : { targetNodeId: targetId }),
      };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `${command} ${clip ? clip.name : String(targetId || 'media')}`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'flow.delay': {
      const dur = Number(node.data.duration ?? 300);
      const unit = node.data.unit === 's' ? 's' : 'ms';
      const stepPayload: PipelineStepOutput = { duration: dur, unit };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Delay ${dur}${unit} (simulated)`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
      break;
    }

    case 'flow.loop-timer': {
      const mode = String(node.data.mode ?? 'for-each');
      if (mode === 'for-each') {
        const list = parseListValue(resolveInputValue(evalCtx, next.indexed, node, 'list', [], visiting, ctx, 'pipelineRef'));
        const cap = Math.min(list.length, Math.max(1, Number(node.data.maxIterations ?? 50)));
        for (let idx = 0; idx < cap; idx += 1) {
          const iterCtx = clonePipelineContextWithStep(ctx, node.id, { item: list[idx], index: idx });
          enqueueOutgoing(next.indexed, node.id, 'tick', iterCtx);
        }
        const donePayload: PipelineStepOutput = { mode, count: cap };
        const doneCtx = clonePipelineContextWithStep(ctx, node.id, donePayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `For Each (${cap} items)`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: donePayload,
        });
        enqueueOutgoing(next.indexed, node.id, 'done', doneCtx);
      } else {
        const stepPayload: PipelineStepOutput = { mode, timerId: String(node.data.timerId ?? 'timer') };
        const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
        env.trace.push({
          step: totalSteps,
          graphId: next.indexed.graph.id,
          nodeId: node.id,
          nodeType: node.type,
          detail: `Timer ${mode} (${String(node.data.timerId ?? 'timer')})`,
          originLayerId: ctx.origin?.layerId ?? null,
          payload: stepPayload,
        });
        if (mode === 'interval-start') enqueueOutgoing(next.indexed, node.id, 'tick', nextCtx);
        else enqueueOutgoing(next.indexed, node.id, 'done', nextCtx);
      }
      break;
    }

    case 'flow.control': {
      const mode = String(node.data.mode ?? 'sequence');
      const stepPayload: PipelineStepOutput = { mode };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Flow Control (${mode})`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      const step1Items = collectOutgoingForPort(next.indexed, node.id, 'step1', nextCtx);
      const step2Items = collectOutgoingForPort(next.indexed, node.id, 'step2', nextCtx);
      if (mode === 'parallel') {
        if (step1Items.length > 0 || step2Items.length > 0) {
          env.runExecutionQueue([...step1Items, ...step2Items], pendingAsyncJobs, dispatch);
        }
      } else {
        if (step1Items.length > 0) {
          env.runExecutionQueue(step1Items, pendingAsyncJobs, dispatch);
        }
        if (step2Items.length > 0) {
          env.runExecutionQueue(step2Items, pendingAsyncJobs, dispatch);
        }
      }
      enqueueOutgoing(next.indexed, node.id, 'done', nextCtx);
      break;
    }

    case 'network.http': {
      const method = String(node.data.method ?? 'GET').trim().toUpperCase();
      const netSettings = next.indexed.graph.networkSettings;
      const url = resolveEndpointWithBaseUrl(String(node.data.url ?? '/api/items'), netSettings?.baseUrl);
      if (node.data.executionMode === 'live') {
        const rawBody = resolveInputValue(evalCtx, next.indexed, node, 'body', node.data.body ?? '', visiting, ctx, 'pipelineRef');
        const bodyStr =
          typeof rawBody === 'string'
            ? rawBody
            : rawBody !== undefined && rawBody !== null && rawBody !== ''
              ? JSON.stringify(rawBody)
              : undefined;
        const loadPayload: PipelineStepOutput = { loading: true, method, url };
        const loadCtx = clonePipelineContextWithStep(ctx, node.id, loadPayload);
        enqueueOutgoing(next.indexed, node.id, 'loading', loadCtx);
        if (pendingAsyncJobs) {
          const safeHeaders = parseGraphSafeHeaders(netSettings?.globalHeaders);
          const authSecretRef =
            node.data.useAuth && netSettings?.authSecretRef ? netSettings.authSecretRef : undefined;
          env.trace.push({
            step: totalSteps,
            graphId: next.indexed.graph.id,
            nodeId: node.id,
            nodeType: node.type,
            detail: `HTTP ${method} ${url} -> loading (live)`,
            originLayerId: ctx.origin?.layerId ?? null,
            payload: { method, url, mode: 'live' },
          });
          pendingAsyncJobs.push({
            kind: 'network.http',
            indexed: next.indexed,
            node,
            ctx,
            request: {
              url,
              method,
              ...(safeHeaders ? { headers: safeHeaders } : {}),
              ...(bodyStr && method !== 'GET' && method !== 'HEAD' ? { body: bodyStr } : {}),
              ...(authSecretRef ? { authSecretRef } : {}),
            },
          });
        } else {
          env.warnings.push(
            `HTTP Request node "${node.id}" is in live mode; use dispatchNodeEventAsync() for live HTTP execution.`,
          );
          const errPayload: PipelineStepOutput = {
            data: null,
            status: 0,
            error: 'Live HTTP requires async execution (dispatchNodeEventAsync).',
          };
          env.latestHttpResponses.set(node.id, {
            data: null,
            status: 0,
            ok: false,
            error: 'Live HTTP requires async execution (dispatchNodeEventAsync).',
          });
          const errCtx = clonePipelineContextWithStep(ctx, node.id, errPayload);
          env.trace.push({
            step: totalSteps,
            graphId: next.indexed.graph.id,
            nodeId: node.id,
            nodeType: node.type,
            detail: `HTTP ${method} ${url} -> live execution requires async runtime`,
            originLayerId: ctx.origin?.layerId ?? null,
            payload: { method, url, status: 0, error: errPayload.error },
          });
          enqueueOutgoing(next.indexed, node.id, 'error', errCtx);
        }
        break;
      }
      const simulatedPayload = { ok: true, method, url, data: { items: [] } };
      const stepPayload: PipelineStepOutput = { data: simulatedPayload, status: 200 };
      env.latestHttpResponses.set(node.id, { data: simulatedPayload, status: 200, ok: true });
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `HTTP ${method} ${url} -> 200 (simulated)`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: { method, url, status: 200 },
      });
      enqueueOutgoing(next.indexed, node.id, 'loading', nextCtx);
      enqueueOutgoing(next.indexed, node.id, 'success', nextCtx);
      break;
    }

    case 'network.socket': {
      const action = String(node.data.action ?? 'listen');
      const channel = String(node.data.channel ?? 'updates');
      const stepPayload: PipelineStepOutput = {
        action,
        channel,
        connected: false,
        simulated: true,
      };
      const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
      env.trace.push({
        step: totalSteps,
        graphId: next.indexed.graph.id,
        nodeId: node.id,
        nodeType: node.type,
        detail: `Socket ${action} #${channel} (simulated — live WebSocket unavailable)`,
        originLayerId: ctx.origin?.layerId ?? null,
        payload: stepPayload,
      });
      if (action === 'listen' || action === 'connect') {
        enqueueOutgoing(next.indexed, node.id, 'onMessage', nextCtx);
      }
      break;
    }

    case 'state.get':
    case 'logic.compare':
    case 'logic.condition':
    case 'logic.math':
    case 'logic.template':
    case 'logic.text':
    case 'logic.list':
    case 'network.json':
      break;
  }
}
