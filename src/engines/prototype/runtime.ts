/**
 * Folio Node Logic v2 — Deterministic Headless Prototype Runtime.
 *
 * Pure TypeScript, zero-DOM, zero-`eval` execution engine supporting all 32
 * primary Folio Node Logic nodes (Sources, Events, State, Logic, Actions,
 * Flow & Timing, Network) plus 100% backward-compatible legacy v1 nodes.
 */

import { getActivePage } from '../../core/document/project';
import { getProjectDesignTokens } from '../../core/document/tokens';
import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  FolioProject,
  LogicFrame,
  LogicValueType,
  LogicVariableValue,
} from '../../core/document/types';
import {
  resolveComponentMasterMotionClips,
  resolvePageMotionClipIndex,
} from '../animation/clipResolver';
import { isBuiltInLogicNodeType, resolveLogicHoverPhase } from './catalog';
import { createLogicEventScheduler } from './eventScheduler';
import { COMPONENT_INSTANCE_NODE_SEP, COMPONENT_INSTANCE_VAR_SEP } from './componentScope';
import {
  evaluateComputedExpression,
  planComputedVariables,
  type ComputedVariablePlan,
  type ComputedVariablePlanInputItem,
} from './computedExpr';
import {
  evaluateLayerTransitionProgress,
  interpolateFillColor,
  interpolateOpacityValue,
  interpolateTransformChannels,
  interpolateTransformString,
} from './layerTransition';
import { serializeVisualTransformToCss, type TransformVisualValues } from './transformValue';
import {
  applyPrototypeOverrideToNode,
  clonePrototypeNodeOverride,
  computeMasterEffectiveNodeOverrides,
  resolveEffectiveComponentVariantSummary,
  type PrototypeNodeOverride,
} from './overrideResolution';
import {
  buildPipelineOriginRef,
  clonePipelineContextWithStep,
  createPipelineContext,
  resolveAstNodeById,
  type PipelineContext,
  type PipelineStepOutput,
} from './pipeline';
import { executeLogicStepNode, type RuntimeStepEnv } from './runtimeActionHandlers';
import type { HoverRevertSnapshot } from './runtimeSetLayerAction';
import type { RuntimeDataEvalContext } from './runtimeDataEvaluator';
import {
  buildMountStarters,
  buildGlobalEventStarters,
  buildNodeEventStarters,
  collectOutgoingForPort,
  type RuntimeStartersEnv,
} from './runtimeStarters';
import {
  MAX_LOGIC_EXECUTION_STEPS,
  type ActiveLayerTransition,
  type CachedExternalData,
  type CachedHttpResponse,
  type DispatchExecutionContext,
  type ExecutionQueueItem,
  type IndexedGraph,
  type ListRemoveMode,
  type LogicExecutionTraceEntry,
  type LogicGlobalEventKind,
  type LogicNodeEventKind,
  type PendingLiveHttpJob,
  type PrototypeAuthContext,
  type PrototypeHttpProxyExecutor,
  type PrototypeHttpProxyRequest,
  type PrototypeHttpProxyResponse,
  type PrototypeRuntime,
  type PrototypeRuntimeFrameOptions,
  type PrototypeRuntimeOptions,
  type PrototypeRuntimeSnapshot,
  type PrototypeStateMachineCommand,
  type PrototypeStorageBucket,
  type PrototypeToastNotice,
  type RuntimeMemoryStorage,
} from './runtimeTypes';
import {
  applyListRemove,
  clampStepBudget,
  coerceVariableValue,
  getApplicableGraphsForPage,
  indexGraph,
  interpolateLogicTemplate,
  invokeLiveHttpProxy,
  normalizeExternalListData,
} from './runtimeValueUtils';

export {
  MAX_LOGIC_EXECUTION_STEPS,
  applyListRemove,
  getApplicableGraphsForPage,
  interpolateLogicTemplate,
};
export type {
  ActiveLayerTransition,
  ListRemoveMode,
  LogicExecutionTraceEntry,
  LogicNodeEventKind,
  PrototypeAuthContext,
  PrototypeHttpProxyExecutor,
  PrototypeHttpProxyRequest,
  PrototypeHttpProxyResponse,
  PrototypeNodeOverride,
  PrototypeRuntime,
  PrototypeRuntimeFrameOptions,
  PrototypeRuntimeOptions,
  PrototypeRuntimeSnapshot,
  PrototypeStateMachineCommand,
  PrototypeStorageBucket,
  PrototypeToastNotice,
};

export function createPrototypeRuntime(
  project: FolioProject,
  options: PrototypeRuntimeOptions = {},
): PrototypeRuntime {
  const initialPage: FolioPage =
    (options.pageId ? project.pages.find((item) => item.id === options.pageId) : undefined) ??
    getActivePage(project);
  const maxSteps = clampStepBudget(options.maxSteps);
  const tokens = getProjectDesignTokens(project);
  const componentsById = new Map<string, ComponentDefinition>(
    project.components.map((component) => [component.id, component]),
  );
  const pagesById = new Map<string, FolioPage>(
    project.pages.map((page) => [page.id, page]),
  );
  const pagesByRoute = new Map<string, FolioPage>(
    project.pages.map((page) => [page.route, page]),
  );
  const themeIds = new Set(tokens.themes.map((theme) => theme.id));

  let activePageId = initialPage.id;
  let activeScopeKind: 'page' | 'component' = 'page';
  let activeScopedAnimations: readonly AnimationClip[] = resolvePageMotionClipIndex(project, initialPage).allClips;
  let activeRoute = initialPage.route;
  let activeThemeId = tokens.activeThemeId;
  let mounted = false;
  let totalSteps = 0;

  let indexedGraphs: IndexedGraph[] = [];
  let astNodesById = new Map<string, DesignNode>();
  let variableTypes = new Map<string, LogicValueType>();
  let variableInitialValues = new Map<string, LogicVariableValue>();
  let variableNameToId = new Map<string, string>();
  let variableScopedNameToId = new Map<string, Map<string, string>>();
  let variablePersist = new Map<string, 'local' | 'session'>();
  let variableComputed = new Map<string, string>();
  let computedPlan: ComputedVariablePlan = planComputedVariables([]);
  let variables: Record<string, LogicVariableValue> = {};
  let privateMemory: Record<string, boolean> = {};
  let memoryStorage: RuntimeMemoryStorage = {
    local: new Map(),
    session: new Map(),
  };
  let nodeOverrides: Record<string, PrototypeNodeOverride> = {};
  let effectiveOverrideRevision = 0;
  let cachedFrameBaseOverrides: Record<string, PrototypeNodeOverride> | null = null;
  let cachedFrameBaseOverrideRevision = -1;
  const frameTransitionOverridesByTarget = new Map<string, PrototypeNodeOverride>();
  const frameTransformChannelsByTarget = new Map<string, TransformVisualValues>();
  const framePreparedTransitionTargets = new Set<string>();
  let playedAnimations: string[] = [];
  let stateMachineCommands: PrototypeStateMachineCommand[] = [];
  let toasts: PrototypeToastNotice[] = [];
  let trace: LogicExecutionTraceEntry[] = [];
  let warnings: string[] = [];
  let firedOnceEvents = new Set<string>();
  const eventScheduler = createLogicEventScheduler();
  const snapshotListeners = new Set<(snapshot: PrototypeRuntimeSnapshot) => void>();
  let executionCounter = 0;

  const nextExecutionId = (prefix: string): string => {
    executionCounter += 1;
    return `${prefix}-${executionCounter}`;
  };

  const persistKeyForVariable = (variableId: string): string => `folio:var:${variableId}`;

  const readPersistedVariable = (
    variableId: string,
    scope: 'local' | 'session',
    expectedType: LogicValueType,
    fallback: LogicVariableValue,
  ): LogicVariableValue | undefined => {
    const key = persistKeyForVariable(variableId);
    let raw: string | null = null;
    const externalBucket = options.storage?.[scope];
    if (externalBucket) {
      try {
        raw = externalBucket.getItem(key);
      } catch {
        raw = null;
      }
    }
    if (raw === null && memoryStorage[scope].has(key)) {
      raw = memoryStorage[scope].get(key) ?? null;
    }
    if (raw === null) return undefined;
    try {
      const parsed = JSON.parse(raw);
      return coerceVariableValue(parsed, expectedType, fallback);
    } catch {
      return coerceVariableValue(raw, expectedType, fallback);
    }
  };

  const writePersistedVariable = (variableId: string, value: LogicVariableValue) => {
    const scope = variablePersist.get(variableId);
    if (!scope) return;
    const key = persistKeyForVariable(variableId);
    let serialized = '';
    try {
      serialized = JSON.stringify(value);
    } catch {
      serialized = String(value);
    }
    memoryStorage[scope].set(key, serialized);
    const externalBucket = options.storage?.[scope];
    if (externalBucket) {
      try {
        externalBucket.setItem(key, serialized);
      } catch {
        // Safe fallback to in-memory storage
      }
    }
  };

  const recomputeComputedVariables = (
    onChanged?: (variableId: string, nextValue: LogicVariableValue) => void,
  ) => {
    if (computedPlan.evaluationOrder.length === 0) return;
    for (const varId of computedPlan.evaluationOrder) {
      const expr = variableComputed.get(varId);
      const expectedType = variableTypes.get(varId);
      if (!expr || !expectedType) continue;
      const sepIdx = varId.lastIndexOf(COMPONENT_INSTANCE_VAR_SEP);
      const scopeMap = sepIdx > 0 ? variableScopedNameToId.get(varId.slice(0, sepIdx)) : undefined;
      const result = evaluateComputedExpression(expr, variables, variableNameToId, scopeMap);
      if (!result.ok) continue;
      const prev = variables[varId];
      const fallback = variableInitialValues.get(varId) ?? prev;
      const nextVal = coerceVariableValue(result.value, expectedType, fallback);
      if (JSON.stringify(nextVal) !== JSON.stringify(prev)) {
        variables[varId] = nextVal;
        writePersistedVariable(varId, nextVal);
        onChanged?.(varId, nextVal);
      }
    }
  };

  const loadVariablesFromGraphs = (preserveVariables: boolean) => {
    if (!preserveVariables) {
      variables = {};
      variableTypes = new Map();
      variableInitialValues = new Map();
      variableNameToId = new Map();
      variableScopedNameToId = new Map();
      variablePersist = new Map();
      variableComputed = new Map();
    }

    const planInputById = new Map<string, ComputedVariablePlanInputItem>();
    for (const entry of indexedGraphs) {
      const instanceId = entry.instanceId;
      const instancePrefix = instanceId ? `${instanceId}${COMPONENT_INSTANCE_VAR_SEP}` : '';
      for (const variable of entry.graph.variables ?? []) {
        variableTypes.set(variable.id, variable.valueType);
        const normalizedInitial = coerceVariableValue(
          variable.initialValue,
          variable.valueType,
          variable.initialValue,
        );
        variableInitialValues.set(variable.id, normalizedInitial);
        const isInstanceLocal = Boolean(instanceId && variable.id.startsWith(instancePrefix));
        if (isInstanceLocal && instanceId) {
          const origId = variable.id.slice(instancePrefix.length);
          let scopeMap = variableScopedNameToId.get(instanceId);
          if (!scopeMap) {
            scopeMap = new Map();
            variableScopedNameToId.set(instanceId, scopeMap);
          }
          scopeMap.set(origId, variable.id);
          scopeMap.set(origId.toLowerCase(), variable.id);
          scopeMap.set(variable.name, variable.id);
          scopeMap.set(variable.name.toLowerCase(), variable.id);
        } else {
          variableNameToId.set(variable.name, variable.id);
          variableNameToId.set(variable.name.toLowerCase(), variable.id);
        }
        if (variable.persist === 'local' || variable.persist === 'session') {
          variablePersist.set(variable.id, variable.persist);
        }
        if (variable.computed && typeof variable.computedExpression === 'string' && variable.computedExpression.trim()) {
          variableComputed.set(variable.id, variable.computedExpression.trim());
        }
        if (!Object.prototype.hasOwnProperty.call(variables, variable.id)) {
          const persisted =
            variable.persist === 'local' || variable.persist === 'session'
              ? readPersistedVariable(variable.id, variable.persist, variable.valueType, normalizedInitial)
              : undefined;
          variables[variable.id] = persisted !== undefined ? persisted : normalizedInitial;
        }
        planInputById.set(variable.id, {
          id: variable.id,
          name: variable.name,
          computed: variable.computed,
          computedExpression: variable.computedExpression,
          ...(isInstanceLocal && instanceId ? { scopeKey: instanceId } : {}),
        });
      }
    }

    computedPlan = planComputedVariables(Array.from(planInputById.values()), {
      variableNameToId,
      scopedNameToIdByScope: variableScopedNameToId,
    });
    for (const diag of computedPlan.diagnostics) {
      const msg = `${diag.code}: ${diag.message}`;
      if (!warnings.includes(msg)) {
        warnings.push(msg);
      }
    }
    recomputeComputedVariables();
  };

  const loadPageContext = (page: FolioPage, preserveVariables: boolean) => {
    activePageId = page.id;
    activeScopeKind = 'page';
    activeScopedAnimations = resolvePageMotionClipIndex(project, page).allClips;
    activeRoute = page.route;
    astNodesById = new Map(page.document.nodes.map((node) => [node.id, node]));
    const applicable = getApplicableGraphsForPage(project, page.id);
    indexedGraphs = applicable.map(indexGraph);

    loadVariablesFromGraphs(preserveVariables);
  };

  const targetComponent = options.componentId
    ? componentsById.get(options.componentId)
    : undefined;

  const loadComponentContext = (component: ComponentDefinition, preserveVariables: boolean) => {
    activePageId = component.id;
    activeScopeKind = 'component';
    activeScopedAnimations = resolveComponentMasterMotionClips(project, component.id).allClips;
    activeRoute = initialPage.route;
    astNodesById = new Map(component.document.nodes.map((node) => [node.id, node]));
    const applicable = project.logicGraphs.filter(
      (graph) =>
        graph.scope === 'project' ||
        (graph.scope === 'component' && graph.targetId === component.id),
    );
    indexedGraphs = applicable.map(indexGraph);
    loadVariablesFromGraphs(preserveVariables);
  };

  let activeTransitions = new Map<string, ActiveLayerTransition>();
  let hoverRevertSnapshots = new Map<string, HoverRevertSnapshot>();

  const resetState = () => {
    activeThemeId = tokens.activeThemeId;
    mounted = false;
    totalSteps = 0;
    privateMemory = {};
    memoryStorage = { local: new Map(), session: new Map() };
    nodeOverrides = {};
    effectiveOverrideRevision += 1;
    cachedFrameBaseOverrides = null;
    cachedFrameBaseOverrideRevision = -1;
    frameTransitionOverridesByTarget.clear();
    frameTransformChannelsByTarget.clear();
    framePreparedTransitionTargets.clear();
    activeTransitions = new Map();
    hoverRevertSnapshots = new Map();
    playedAnimations = [];
    stateMachineCommands = [];
    toasts = [];
    trace = [];
    warnings = [];
    firedOnceEvents = new Set();
    eventScheduler.cancelAll();
    executionCounter = 0;
    if (targetComponent) {
      loadComponentContext(targetComponent, false);
    } else {
      loadPageContext(initialPage, false);
    }
  };

  resetState();

  const ensureNodeOverride = (nodeId: string): PrototypeNodeOverride => {
    // Any action that writes an override passes through this boundary.
    // Invalidate the immutable frame-base cache once before the next RAF sample.
    effectiveOverrideRevision += 1;
    cachedFrameBaseOverrides = null;
    cachedFrameBaseOverrideRevision = -1;
    if (!nodeOverrides[nodeId]) {
      nodeOverrides[nodeId] = {};
    }
    return nodeOverrides[nodeId];
  };

  const getFrameBaseOverrides = (): Record<string, PrototypeNodeOverride> => {
    if (!targetComponent) return nodeOverrides;
    if (
      cachedFrameBaseOverrides &&
      cachedFrameBaseOverrideRevision === effectiveOverrideRevision
    ) {
      return cachedFrameBaseOverrides;
    }
    cachedFrameBaseOverrides = computeMasterEffectiveNodeOverrides(
      targetComponent,
      astNodesById,
      nodeOverrides,
    );
    cachedFrameBaseOverrideRevision = effectiveOverrideRevision;
    return cachedFrameBaseOverrides;
  };

  const getEffectiveOverridesMap = (): Record<string, PrototypeNodeOverride> => {
    if (targetComponent) {
      return computeMasterEffectiveNodeOverrides(targetComponent, astNodesById, nodeOverrides);
    }
    const cloned: Record<string, PrototypeNodeOverride> = {};
    for (const [id, override] of Object.entries(nodeOverrides)) {
      cloned[id] = clonePrototypeNodeOverride(override);
    }
    return cloned;
  };

  const getEffectiveNodeOverride = (nodeId: string): PrototypeNodeOverride | undefined => {
    if (targetComponent) {
      return computeMasterEffectiveNodeOverrides(targetComponent, astNodesById, nodeOverrides)[nodeId];
    }
    return nodeOverrides[nodeId];
  };

  const resolveEffectiveAstNodeById = (nodeId: string): DesignNode | undefined => {
    if (!nodeId) return undefined;
    if (targetComponent) {
      const base = resolveAstNodeById(nodeId, astNodesById, componentsById, tokens);
      if (!base) return undefined;
      return applyPrototypeOverrideToNode(base, getEffectiveNodeOverride(nodeId));
    }
    if (nodeId.includes(COMPONENT_INSTANCE_NODE_SEP)) {
      const segments = nodeId.split(COMPONENT_INSTANCE_NODE_SEP);
      const rootInst = astNodesById.get(segments[0]);
      if (rootInst && rootInst.type === 'component-instance') {
        const master = componentsById.get(rootInst.componentId);
        if (master && segments.length === 2) {
          const summary = resolveEffectiveComponentVariantSummary({
            component: master,
            instanceNode: rootInst,
            nodeOverrides,
            explicitNodeOverrides: nodeOverrides,
            tokens,
          });
          const resolvedChild = summary.effectiveNodes.find((n) => n.id === segments[1]);
          if (resolvedChild) return resolvedChild;
        }
      }
    }
    const base = resolveAstNodeById(nodeId, astNodesById, componentsById, tokens);
    return base ? applyPrototypeOverrideToNode(base, nodeOverrides[nodeId]) : undefined;
  };

  const latestHttpResponses = new Map<string, CachedHttpResponse>();
  const latestExternalData = new Map<string, CachedExternalData>();

  const dataEvalCtx: RuntimeDataEvalContext = {
    get variables() { return variables; },
    get privateMemory() { return privateMemory; },
    get memoryStorage() { return memoryStorage; },
    get variableNameToId() { return variableNameToId; },
    pagesById,
    get activeRoute() { return activeRoute; },
    get activeThemeId() { return activeThemeId; },
    options,
    get warnings() { return warnings; },
    latestExternalData,
    latestHttpResponses,
    getEffectiveNodeOverride,
    resolveEffectiveAstNodeById,
  };

  const startersEnv: RuntimeStartersEnv = {
    get indexedGraphs() { return indexedGraphs; },
    get activePageId() { return activePageId; },
    get astNodesById() { return astNodesById; },
    componentsById,
    get activeScopedAnimations() { return activeScopedAnimations; },
    tokens,
    nextExecutionId,
  };

  const runExecutionQueue = (
    initialQueue: ExecutionQueueItem[],
    pendingAsyncJobs?: PendingLiveHttpJob[],
    sharedDispatch?: DispatchExecutionContext,
  ) => {
    const queue: ExecutionQueueItem[] = [...initialQueue];
    const isTopLevel = !sharedDispatch;
    const dispatch: DispatchExecutionContext = sharedDispatch ?? {
      steps: 0,
      transformedTargets: new Set<string>(),
      initialTransformByTarget: new Map<string, string>(),
    };
    if (isTopLevel) {
      activeTransitions = new Map();
    }

    interface ActiveFrameTraceGroup {
      readonly frame: LogicFrame;
      readonly traceIndex: number;
      readonly nestedSteps: LogicExecutionTraceEntry[];
      lastPayload?: PipelineStepOutput;
    }
    const activeFrameGroups = new Map<string, ActiveFrameTraceGroup>();

    const enqueueOutgoing = (
      indexed: IndexedGraph,
      nodeId: string,
      portId: string,
      nextContext: PipelineContext,
    ) => {
      const bakedEntry = indexed.compiledStepByNodeId.get(nodeId);
      if (bakedEntry) {
        // Execute internal sub-graph transitions directly via pre-compiled plan (zero raw graph edge scan)
        const internalNext = bakedEntry.step.nextByPort[portId] ?? [];
        for (const edge of internalNext) {
          queue.push({ indexed, nodeId: edge.targetNodeId, context: nextContext });
        }
        // Forward any boundary-exiting connections leaving the Baked Frame to external nodes
        const outgoingAll = indexed.outgoingBySource.get(`${nodeId}:${portId}`) ?? [];
        for (const conn of outgoingAll) {
          if (!bakedEntry.childSet.has(conn.targetNodeId)) {
            queue.push({ indexed, nodeId: conn.targetNodeId, context: nextContext });
          }
        }
        return;
      }
      const connections = indexed.outgoingBySource.get(`${nodeId}:${portId}`) ?? [];
      for (const conn of connections) {
        queue.push({ indexed, nodeId: conn.targetNodeId, context: nextContext });
      }
    };

    const enqueueStateChangeListeners = (variableId: string, nextValue: LogicVariableValue) => {
      for (const candidateGraph of indexedGraphs) {
        for (const candidateNode of candidateGraph.graph.nodes) {
          if (
            candidateNode.type === 'event.on-state-change' &&
            candidateNode.data.variableId === variableId
          ) {
            const stateOrigin = candidateGraph.instanceId
              ? buildPipelineOriginRef(
                  candidateGraph.instanceId,
                  astNodesById,
                  componentsById,
                  activeScopedAnimations,
                  tokens,
                )
              : null;
            const freshCtx = createPipelineContext(
              nextExecutionId('state'),
              'state-change',
              stateOrigin,
            );
            queue.push({
              indexed: candidateGraph,
              nodeId: candidateNode.id,
              context: freshCtx,
              initialStepPayload: { variableId, value: nextValue },
            });
          }
        }
      }
    };

    while (queue.length > 0) {
      if (dispatch.steps >= maxSteps) {
        warnings.push(`Execution halted after reaching the deterministic step budget (${maxSteps}).`);
        break;
      }
      const next = queue.shift()!;
      const node = next.indexed.nodesById.get(next.nodeId);
      if (!node || !isBuiltInLogicNodeType(node.type)) continue;
      if (node.type.startsWith('event.') && next.eventScheduled !== true) {
        const scheduleKey = `${next.indexed.graph.id}:${next.indexed.instanceId ?? ''}:${node.id}`;
        const scheduleResult = eventScheduler.schedule(scheduleKey, node.data, () => {
          void runExecutionQueueAsync([{ ...next, eventScheduled: true }]).then(() => {
            const snapshot = getSnapshot();
            for (const listener of snapshotListeners) {
              try {
                listener(snapshot);
              } catch {
                // A view subscriber must not interrupt the execution of other listeners.
              }
            }
          });
        });
        if (scheduleResult !== 'immediate') continue;
      }
      const ctx = next.context;

      // Respect Once flag on event nodes
      const isHoverRestore = node.type === 'event.on-hover' && ctx.eventKind === 'hover-leave' && resolveLogicHoverPhase(node.data.phase) === 'both';
      if (node.type.startsWith('event.') && node.data.once === true && !isHoverRestore) {
        const onceKey = `${next.indexed.graph.id}:${node.id}`;
        if (firedOnceEvents.has(onceKey)) continue;
        firedOnceEvents.add(onceKey);
      }

      dispatch.steps += 1;
      totalSteps += 1;
      const visiting = new Set<string>();
      const activeBakedEntry = next.indexed.compiledStepByNodeId.get(node.id);
      let activeFrameGroup: ActiveFrameTraceGroup | undefined;
      if (activeBakedEntry) {
        const groupKey = `${ctx.executionId}:${next.indexed.instanceId ?? ''}:${activeBakedEntry.frame.id}`;
        activeFrameGroup = activeFrameGroups.get(groupKey);
        if (!activeFrameGroup) {
          const traceIndex = trace.length;
          trace.push({
            step: totalSteps,
            graphId: next.indexed.graph.id,
            nodeId: activeBakedEntry.frame.id,
            nodeType: 'logic.frame.baked',
            frameId: activeBakedEntry.frame.id,
            frameTitle: activeBakedEntry.frame.title,
            detail: `Baked Frame “${activeBakedEntry.frame.title}” (0 steps)`,
            originLayerId: ctx.origin?.layerId ?? null,
            nestedSteps: [],
          });
          activeFrameGroup = {
            frame: activeBakedEntry.frame,
            traceIndex,
            nestedSteps: [],
          };
          activeFrameGroups.set(groupKey, activeFrameGroup);
        }
      }
      const traceLenBefore = trace.length;

      executeLogicStepNode(
        stepEnv,
        next,
        node,
        ctx,
        visiting,
        dispatch,
        totalSteps,
        pendingAsyncJobs,
        enqueueOutgoing,
        enqueueStateChangeListeners,
      );

      if (activeFrameGroup && trace.length > traceLenBefore) {
        const addedEntries = trace.splice(traceLenBefore);
        for (const entry of addedEntries) {
          activeFrameGroup.nestedSteps.push(entry);
          if (entry.payload) {
            activeFrameGroup.lastPayload = entry.payload;
          }
        }
        const count = activeFrameGroup.nestedSteps.length;
        const existingGroup = trace[activeFrameGroup.traceIndex];
        if (existingGroup) {
          trace[activeFrameGroup.traceIndex] = {
            ...existingGroup,
            detail: `Baked Frame “${activeFrameGroup.frame.title}” (${count} step${count === 1 ? '' : 's'})`,
            ...(activeFrameGroup.lastPayload ? { payload: { ...activeFrameGroup.lastPayload } } : {}),
            nestedSteps: [...activeFrameGroup.nestedSteps],
          };
        }
      }
    }
  };

  const stepEnv: RuntimeStepEnv = {
    project,
    tokens,
    targetComponent,
    componentsById,
    pagesByRoute,
    themeIds,
    get activePageId() { return activePageId; },
    get activeScopeKind() { return activeScopeKind; },
    get astNodesById() { return astNodesById; },
    get variableTypes() { return variableTypes; },
    get variableInitialValues() { return variableInitialValues; },
    get variables() { return variables; },
    get privateMemory() { return privateMemory; },
    get memoryStorage() { return memoryStorage; },
    get nodeOverrides() { return nodeOverrides; },
    get activeTransitions() { return activeTransitions; },
    get hoverRevertSnapshots() { return hoverRevertSnapshots; },
    get playedAnimations() { return playedAnimations; },
    get stateMachineCommands() { return stateMachineCommands; },
    get toasts() { return toasts; },
    get trace() { return trace; },
    get warnings() { return warnings; },
    latestHttpResponses,
    latestExternalData,
    dataEvalCtx,
    ensureNodeOverride,
    getEffectiveNodeOverride,
    resolveEffectiveAstNodeById,
    writePersistedVariable,
    recomputeComputedVariables,
    setActiveRoute: (route: string) => { activeRoute = route; },
    setActiveThemeId: (themeId: string) => { activeThemeId = themeId; },
    loadPageContext,
    runExecutionQueue,
  };

  const getSnapshot = (): PrototypeRuntimeSnapshot => {
    const clonedOverrides = getEffectiveOverridesMap();
    const clonedExplicitOverrides: Record<string, PrototypeNodeOverride> = {};
    for (const [id, override] of Object.entries(nodeOverrides)) {
      clonedExplicitOverrides[id] = clonePrototypeNodeOverride(override);
    }
    return {
      pageId: activePageId,
      activeRoute,
      activeThemeId,
      mounted,
      stepCount: totalSteps,
      variables: { ...variables },
      privateMemory: { ...privateMemory },
      nodeOverrides: clonedOverrides,
      explicitNodeOverrides: clonedExplicitOverrides,
      playedAnimations: [...playedAnimations],
      ...(stateMachineCommands.length > 0 ? { stateMachineCommands: [...stateMachineCommands] } : {}),
      ...(toasts.length > 0 ? { toasts: [...toasts] } : {}),
      trace: trace.map((entry) => ({
        ...entry,
        ...(entry.payload ? { payload: { ...entry.payload } } : {}),
        ...(entry.nestedSteps
          ? {
              nestedSteps: entry.nestedSteps.map((nested) => ({
                ...nested,
                ...(nested.payload ? { payload: { ...nested.payload } } : {}),
              })),
            }
          : {}),
      })),
      warnings: [...warnings],
    };
  };

  const runExecutionQueueAsync = async (initialQueue: ExecutionQueueItem[]) => {
    let pending: PendingLiveHttpJob[] = [];
    runExecutionQueue(initialQueue, pending);
    let asyncDepth = 0;
    while (pending.length > 0 && asyncDepth < 16) {
      asyncDepth += 1;
      const batch = pending;
      pending = [];
      for (const job of batch) {
        const res = await invokeLiveHttpProxy(job.request, options.httpProxyExecutor);
        if (job.kind === 'network.http') {
          const ok = Boolean(res.ok);
          const stepOut: PipelineStepOutput = {
            data: res.data ?? null,
            status: res.status ?? 0,
            ok,
            ...(res.error ? { error: res.error } : {}),
          };
          latestHttpResponses.set(job.node.id, {
            data: res.data ?? null,
            status: res.status ?? 0,
            ok,
            error: res.error,
          });
          totalSteps += 1;
          trace.push({
            step: totalSteps,
            graphId: job.indexed.graph.id,
            nodeId: job.node.id,
            nodeType: job.node.type,
            detail: `HTTP ${job.request.method} ${job.request.url} -> ${res.status ?? 0} (${ok ? 'live ok' : 'live error'})`,
            originLayerId: job.ctx.origin?.layerId ?? null,
            payload: {
              method: job.request.method,
              url: job.request.url,
              status: res.status ?? 0,
              ok,
              ...(res.error ? { error: res.error } : {}),
            },
          });
          const resCtx = clonePipelineContextWithStep(job.ctx, job.node.id, stepOut);
          const nextItems = collectOutgoingForPort(
            job.indexed,
            job.node.id,
            ok ? 'success' : 'error',
            resCtx,
          );
          if (nextItems.length > 0) {
            runExecutionQueue(nextItems, pending);
          }
        } else {
          const ok = Boolean(res.ok);
          const listData = ok ? normalizeExternalListData(res.data) : [];
          const stepOut: PipelineStepOutput = {
            data: listData,
            count: listData.length,
            status: res.status ?? 0,
            ok,
            ...(res.error ? { error: res.error } : {}),
          };
          latestExternalData.set(job.node.id, {
            data: listData,
            count: listData.length,
            status: res.status ?? 0,
            ok,
            error: res.error,
          });
          totalSteps += 1;
          trace.push({
            step: totalSteps,
            graphId: job.indexed.graph.id,
            nodeId: job.node.id,
            nodeType: job.node.type,
            detail: `External Data GET ${job.request.url} -> ${res.status ?? 0} (${ok ? `${listData.length} items` : 'error'})`,
            originLayerId: job.ctx.origin?.layerId ?? null,
            payload: {
              url: job.request.url,
              status: res.status ?? 0,
              count: listData.length,
              ok,
              ...(res.error ? { error: res.error } : {}),
            },
          });
          if (!ok) {
            warnings.push(
              `External Data node "${job.node.id}" failed (${res.status ?? 0}): ${res.error ?? 'Request failed.'}`,
            );
          } else {
            const resCtx = clonePipelineContextWithStep(job.ctx, job.node.id, stepOut);
            const nextItems = collectOutgoingForPort(job.indexed, job.node.id, 'onReady', resCtx);
            if (nextItems.length > 0) {
              runExecutionQueue(nextItems, pending);
            }
          }
        }
      }
    }
  };

  return {
    subscribe(listener: (snapshot: PrototypeRuntimeSnapshot) => void) {
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },

    dispose() {
      eventScheduler.cancelAll();
      snapshotListeners.clear();
    },

    mount() {
      if (mounted) return getSnapshot();
      mounted = true;
      const starters = buildMountStarters(startersEnv);
      if (starters.length > 0) {
        runExecutionQueue(starters);
      }
      return getSnapshot();
    },

    async mountAsync() {
      if (mounted) return getSnapshot();
      mounted = true;
      const starters = buildMountStarters(startersEnv);
      if (starters.length > 0) {
        await runExecutionQueueAsync(starters);
      }
      return getSnapshot();
    },

    dispatchGlobalEvent(event: LogicGlobalEventKind, payload?: unknown) {
      const starters = buildGlobalEventStarters(startersEnv, event, payload);
      if (starters.length > 0) {
        runExecutionQueue(starters);
      }
      return getSnapshot();
    },

    async dispatchGlobalEventAsync(event: LogicGlobalEventKind, payload?: unknown) {
      const starters = buildGlobalEventStarters(startersEnv, event, payload);
      if (starters.length > 0) {
        await runExecutionQueueAsync(starters);
      }
      return getSnapshot();
    },

    dispatchNodeEvent(nodeId: string, event: LogicNodeEventKind, payload?: unknown) {
      const starters = buildNodeEventStarters(startersEnv, nodeId, event, payload);
      if (starters.length > 0) {
        runExecutionQueue(starters);
      }
      return getSnapshot();
    },

    async dispatchNodeEventAsync(nodeId: string, event: LogicNodeEventKind, payload?: unknown) {
      const starters = buildNodeEventStarters(startersEnv, nodeId, event, payload);
      if (starters.length > 0) {
        await runExecutionQueueAsync(starters);
      }
      return getSnapshot();
    },

    setVariable(variableId: string, value: LogicVariableValue) {
      const expectedType = variableTypes.get(variableId);
      if (!expectedType) {
        warnings.push(`Cannot set undeclared variable "${variableId}".`);
        return getSnapshot();
      }
      const prev = variables[variableId];
      const coerced = coerceVariableValue(value, expectedType, prev);
      variables[variableId] = coerced;
      writePersistedVariable(variableId, coerced);
      const changedIds: Array<{ id: string; val: LogicVariableValue }> = [];
      if (coerced !== prev) {
        changedIds.push({ id: variableId, val: coerced });
      }
      recomputeComputedVariables((cId, cVal) => {
        changedIds.push({ id: cId, val: cVal });
      });
      if (changedIds.length > 0) {
        const starters: ExecutionQueueItem[] = [];
        for (const changed of changedIds) {
          for (const indexed of indexedGraphs) {
            for (const node of indexed.graph.nodes) {
              if (node.type === 'event.on-state-change' && node.data.variableId === changed.id) {
                const stateOrigin = indexed.instanceId
                  ? buildPipelineOriginRef(
                      indexed.instanceId,
                      astNodesById,
                      componentsById,
                      activeScopedAnimations,
                      tokens,
                    )
                  : null;
                starters.push({
                  indexed,
                  nodeId: node.id,
                  context: createPipelineContext(nextExecutionId('state'), 'state-change', stateOrigin),
                  initialStepPayload: { variableId: changed.id, value: changed.val },
                });
              }
            }
          }
        }
        if (starters.length > 0) {
          runExecutionQueue(starters);
        }
      }
      return getSnapshot();
    },

    reset() {
      const page = pagesById.get(initialPage.id) ?? initialPage;
      latestHttpResponses.clear();
      latestExternalData.clear();
      loadPageContext(page, false);
      resetState();
      return getSnapshot();
    },

    getSnapshot,

    getActiveTransitions() {
      return [...activeTransitions.values()].map((entry) => ({
        ...entry,
        ...(entry.spring ? { spring: { ...entry.spring } } : {}),
      }));
    },

    getMaxTransitionDurationMs() {
      let maxMs = 0;
      for (const entry of activeTransitions.values()) {
        if (entry.durationMs > maxMs) maxMs = entry.durationMs;
      }
      return maxMs;
    },

    evaluateOverridesAtTime(
      elapsedMs: number,
      reusableFrameOverrides?: Record<string, PrototypeNodeOverride>,
      frameOptions: PrototypeRuntimeFrameOptions = {},
    ) {
      const baseOverrides = reusableFrameOverrides ? getFrameBaseOverrides() : null;
      const evaluated = reusableFrameOverrides ?? getEffectiveOverridesMap();
      if (reusableFrameOverrides && baseOverrides) {
        for (const id in evaluated) delete evaluated[id];
        for (const id in baseOverrides) evaluated[id] = baseOverrides[id];
      }
      framePreparedTransitionTargets.clear();
      if (activeTransitions.size === 0) {
        if (reusableFrameOverrides) {
          frameTransitionOverridesByTarget.clear();
          frameTransformChannelsByTarget.clear();
        }
        return evaluated;
      }
      const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;

      for (const tr of activeTransitions.values()) {
        const rawT = tr.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, safeElapsed / tr.durationMs));
        if (rawT >= 1) continue;
        const eased = evaluateLayerTransitionProgress(rawT, tr.easing, tr.spring, tr.durationMs);
        let target: PrototypeNodeOverride;
        if (reusableFrameOverrides) {
          const targetId = tr.targetNodeId;
          let scratch = frameTransitionOverridesByTarget.get(targetId);
          if (!scratch) {
            scratch = {};
            frameTransitionOverridesByTarget.set(targetId, scratch);
          }
          if (!framePreparedTransitionTargets.has(targetId)) {
            for (const key in scratch) delete (scratch as Record<string, unknown>)[key];
            const baseOverride = baseOverrides?.[targetId];
            if (baseOverride) Object.assign(scratch, baseOverride);
            evaluated[targetId] = scratch;
            framePreparedTransitionTargets.add(targetId);
          }
          target = scratch;
        } else {
          target = evaluated[tr.targetNodeId]
            ? clonePrototypeNodeOverride(evaluated[tr.targetNodeId])
            : {};
          evaluated[tr.targetNodeId] = target;
        }
        if (tr.property === 'transform') {
          let reusableChannels = frameTransformChannelsByTarget.get(tr.targetNodeId);
          if (!reusableChannels) {
            reusableChannels = {
              translateX: 0,
              translateY: 0,
              rotate: 0,
              scaleX: 1,
              scaleY: 1,
              uniformScale: true,
            };
            frameTransformChannelsByTarget.set(tr.targetNodeId, reusableChannels);
          }
          const channels = interpolateTransformChannels(
            tr.transformFromChannels,
            tr.transformToChannels,
            eased,
            rawT,
            reusableFrameOverrides ? reusableChannels : undefined,
          );
          if (channels) {
            target.transformChannels = channels;
            if (frameOptions.serializeTransformChannels === false) {
              // Native Canvas consumes TRS channels directly. Avoid a compatibility
              // CSS string allocation on every RAF tick.
              delete target.transform;
            } else {
              target.transform = rawT <= 0
                ? (typeof tr.fromValue === 'string' ? tr.fromValue : '')
                : serializeVisualTransformToCss(channels);
            }
          } else {
            delete target.transformChannels;
            target.transform = interpolateTransformString(
              typeof tr.fromValue === 'string' ? tr.fromValue : '',
              typeof tr.toValue === 'string' ? tr.toValue : '',
              eased,
              rawT,
            );
          }
        } else if (tr.property === 'opacity') {
          target.opacity = interpolateOpacityValue(
            typeof tr.fromValue === 'number' ? tr.fromValue : 1,
            typeof tr.toValue === 'number' ? tr.toValue : 1,
            eased,
            rawT,
          );
        } else if (tr.property === 'fill') {
          target.fill = interpolateFillColor(
            typeof tr.fromValue === 'string' ? tr.fromValue : '',
            typeof tr.toValue === 'string' ? tr.toValue : '',
            eased,
            rawT,
          );
        }
        evaluated[tr.targetNodeId] = target;
      }
      if (reusableFrameOverrides) {
        // Drop per-target scratch when its transition has completed or was replaced.
        for (const targetId of frameTransitionOverridesByTarget.keys()) {
          if (framePreparedTransitionTargets.has(targetId)) continue;
          frameTransitionOverridesByTarget.delete(targetId);
          frameTransformChannelsByTarget.delete(targetId);
        }
      }
      return evaluated;
    },
  };
}
