import { SOURCE_ELEMENT_EVENT_PORT_TO_KIND } from '../prototype/catalog';
import { parseSetLayerActionsConfig } from '../prototype/setLayerActions';

export interface LogicGraphUsageNode {
  readonly id: string;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

export interface LogicGraphUsageConnection {
  readonly sourceNodeId: string;
  readonly sourcePortId: string;
  readonly targetNodeId: string;
  readonly targetPortId: string;
}

export interface LogicGraphUsageBakedFrame {
  readonly id: string;
  readonly childNodeIds: readonly string[];
  readonly compiledPlan: {
    readonly entryNodeIds?: readonly string[];
    readonly steps: readonly {
      readonly nodeId: string;
      readonly nextByPort: Readonly<
        Record<string, readonly { readonly targetNodeId: string; readonly targetPort: string }[]>
      >;
      readonly dataInputs: Readonly<
        Record<string, { readonly sourceNodeId: string; readonly sourcePort: string }>
      >;
    }[];
  };
}

export interface LogicGraphUsageSlice {
  readonly id: string;
  readonly instanceId?: string;
  readonly nodes: readonly LogicGraphUsageNode[];
  readonly connections: readonly LogicGraphUsageConnection[];
  readonly bakedFrames?: readonly LogicGraphUsageBakedFrame[];
}

export interface AnalyzeReactLogicUsageInput {
  readonly graphs: readonly LogicGraphUsageSlice[];
  readonly variableTypes: Readonly<Record<string, string>>;
  readonly variablePersist: Readonly<Record<string, 'local' | 'session'>>;
  readonly variableComputed: Readonly<Record<string, string>>;
  readonly variableComputedOrder?: readonly string[];
  readonly hasSetLayerTimingFns: boolean;
  readonly hasToastAction: boolean;
  readonly hasThemeAction: boolean;
  readonly hasNavigation: boolean;
  readonly hasAnimationAction: boolean;
  readonly hasVariantTargets: boolean;
  readonly usesLiveHttp: boolean;
  readonly usesStorage: boolean;
  readonly usesComputed: boolean;
  readonly needsDomTargetLookup: boolean;
  readonly needsFindFolioEl: boolean;
}

export interface LogicRuntimeFeatureFlags {
  readonly usedNodeTypes: ReadonlySet<string>;
  readonly usedTriggerKinds: ReadonlySet<string>;
  readonly hasVariables: boolean;
  readonly hasDeclaredVariables: boolean;
  readonly hasListVariables: boolean;
  readonly hasObjectVariables: boolean;
  readonly hasComputedVariables: boolean;
  readonly hasPersistedVariables: boolean;
  readonly usesInitialVars: boolean;
  readonly usesVarTypes: boolean;
  readonly usesVarNameToId: boolean;
  readonly usesCoerceVar: boolean;
  readonly usesPersistVarValue: boolean;
  readonly usesRecomputeComputedVars: boolean;
  readonly usesNotifyStateChange: boolean;
  readonly usesRegex: boolean;
  readonly usesListHelpers: boolean;
  readonly usesObjHelpers: boolean;
  readonly usesGetNestedVal: boolean;
  readonly usesSetNestedVal: boolean;
  readonly usesNestedPathHelpers: boolean;
  readonly usesSetLayerMulti: boolean;
  readonly usesSetLayerLegacy: boolean;
  readonly usesSetLayerVisible: boolean;
  readonly usesNodeInitialVisible: boolean;
  readonly usesSetLayerTimingFns: boolean;
  readonly usesTransformActions: boolean;
  readonly usesKeyCombo: boolean;
  readonly usesDelay: boolean;
  readonly usesLoopTimer: boolean;
  readonly usesLoopForEach: boolean;
  readonly usesTimeouts: boolean;
  readonly usesAsyncTimers: boolean;
  readonly usesResumeTrigger: boolean;
  readonly usesHttp: boolean;
  readonly usesExternalData: boolean;
  readonly usesSocket: boolean;
  readonly usesNetworkSettings: boolean;
  readonly usesMemoryStorageRef: boolean;
  readonly usesRouteRef: boolean;
  readonly usesPageRouteById: boolean;
  readonly usesActivePageId: boolean;
  readonly usesThemeRef: boolean;
  readonly usesPrivateToggleMemory: boolean;
  readonly usesOnceEvents: boolean;
  readonly usesBakedFrames: boolean;
  readonly usesInstanceComponentById: boolean;
  readonly usesNodeMeta: boolean;
  readonly usesBuildOrigin: boolean;
  readonly usesCreateCtx: boolean;
  readonly usesCloneCtx: boolean;
  readonly usesTextFormatNumber: boolean;
  readonly usesTemplateInterpolation: boolean;
  readonly usesThemeSystemForm: boolean;
  readonly usesNonThemeSystemForm: boolean;
  readonly usesSystemFormStorage: boolean;
  readonly usesSystemFormClipboard: boolean;
  readonly usesActionSetVariant: boolean;
  readonly usesActionSetTheme: boolean;
  readonly usesActionNavigate: boolean;
  readonly usesNavigateScrollTo: boolean;
  readonly usesNavigateRoute: boolean;
  readonly usesActionAnimation: boolean;
  readonly usesMediaStateMachine: boolean;
  readonly usesOverlayShowToast: boolean;
  readonly usesOverlayModalDrawer: boolean;
  readonly usesEvalData: boolean;
  readonly usesResolveIn: boolean;
  readonly usesHasDynIn: boolean;
  readonly usesResolvePipelineRef: boolean;
  readonly usesResolveTargetSelector: boolean;
  readonly usesResolveTargetId: boolean;
  readonly usesTargetNodeIdParam: boolean;
  readonly usesExtraPayloadParam: boolean;
}

const EXEC_ONLY_TARGET_PORTS = new Set(['exec', 'in']);
const REF_DATA_FIELDS = ['pipelineRef', 'leftRef', 'rightRef'] as const;

function hasNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isOriginRef(val: unknown): boolean {
  return typeof val === 'string' && val.trim().startsWith('origin:');
}

function isStepRef(val: unknown): boolean {
  return typeof val === 'string' && val.trim().startsWith('step:');
}

/**
 * Pure, framework-independent static analyzer that inspects a page's compiled
 * Node Logic graphs and variable metadata to compute deterministic tree-shaking
 * feature flags for exported React TSX runtimes.
 */
export function analyzeReactLogicUsage(
  input: AnalyzeReactLogicUsageInput,
): LogicRuntimeFeatureFlags {
  const {
    graphs,
    variableTypes,
    variablePersist,
    variableComputed,
    variableComputedOrder,
    hasSetLayerTimingFns,
    hasToastAction,
    hasThemeAction,
    hasNavigation,
    hasAnimationAction,
    hasVariantTargets,
    usesLiveHttp,
    usesStorage,
    usesComputed,
    needsDomTargetLookup,
  } = input;

  const usedNodeTypes = new Set<string>();
  const usedTriggerKinds = new Set<string>();

  let hasVariableToggle = false;
  let usesPrivateToggleMemory = false;
  let usesRegex = false;
  let usesOnceEvents = false;
  let usesBakedFrames = false;
  let usesSetLayerMulti = false;
  let usesSetLayerLegacy = false;
  let usesSetLayerVisible = false;
  let usesTransformActions = false;
  let usesLoopTimer = false;
  let usesLoopForEach = false;
  let usesTextFormatNumber = false;
  let usesTemplateInterpolation = false;
  let usesThemeSystemForm = false;
  let usesNonThemeSystemForm = false;
  let usesJsonGetField = false;
  let usesPipelineTargetMode = false;
  let usesAnyPipelineRef = false;
  let usesOriginPipelineRef = false;
  let usesStepPipelineRef = false;
  let hasAnyDataInputEdge = false;
  let usesStateUpdateReset = false;
  let usesStateUpdateObjectSetProp = false;
  let usesOverlayModalDrawer = false;
  let usesOverlayShowToast = false;
  let usesNavigateScrollTo = false;
  let usesNavigateRoute = false;
  let usesMediaStateMachine = false;
  let usesSystemFormClipboard = false;
  let usesSystemFormStorage = false;
  let usesSystemFormStorageWrite = false;

  const eventOrSourceNodeIds = new Set<string>();

  for (const g of graphs) {
    if (g.bakedFrames && g.bakedFrames.length > 0) {
      usesBakedFrames = true;
      for (const bf of g.bakedFrames) {
        for (const step of bf.compiledPlan.steps) {
          if (Object.keys(step.dataInputs).length > 0) {
            hasAnyDataInputEdge = true;
          }
        }
      }
    }

    for (const n of g.nodes) {
      usedNodeTypes.add(n.type);
      const data = n.data ?? {};

      if (n.type.startsWith('event.') || n.type.startsWith('source.')) {
        eventOrSourceNodeIds.add(n.id);
      }

      if (data.targetMode === 'pipeline') {
        usesPipelineTargetMode = true;
      }

      for (const field of REF_DATA_FIELDS) {
        const refVal = data[field];
        if (hasNonEmptyString(refVal)) {
          usesAnyPipelineRef = true;
          if (isOriginRef(refVal)) usesOriginPipelineRef = true;
          if (isStepRef(refVal)) usesStepPipelineRef = true;
        }
      }

      if (n.type.startsWith('event.') && data.once === true) {
        usesOnceEvents = true;
      }

      // Trigger kinds discovery
      if (n.type === 'event.on-page-load') {
        usedTriggerKinds.add('page-load');
      } else if (n.type === 'event.on-lifecycle') {
        const trig = String(data.trigger ?? 'page-load');
        if (trig === 'resize') usedTriggerKinds.add('resize');
        else usedTriggerKinds.add('page-load');
      } else if (n.type === 'source.page' || n.type === 'source.context' || n.type === 'source.external') {
        usedTriggerKinds.add('page-load');
      } else if (n.type === 'event.on-click') {
        const mode = String(data.mode ?? 'click');
        if (mode === 'double-click') usedTriggerKinds.add('double-click');
        else if (mode === 'click-outside') usedTriggerKinds.add('click-outside');
        else usedTriggerKinds.add('click');
      } else if (n.type === 'event.on-hover') {
        const phase = String(data.phase ?? 'enter');
        if (phase === 'both') {
          usedTriggerKinds.add('hover-enter');
          usedTriggerKinds.add('hover-leave');
        } else {
          usedTriggerKinds.add(phase === 'leave' ? 'hover-leave' : 'hover-enter');
        }
      } else if (n.type === 'event.on-input') {
        const mode = String(data.mode ?? data.trigger ?? 'change');
        usedTriggerKinds.add(`input-${mode}`);
      } else if (n.type === 'event.on-drag') {
        const phase = String(data.phase ?? 'start');
        usedTriggerKinds.add(`drag-${phase}`);
      } else if (n.type === 'event.on-scroll-view') {
        const mode = String(data.mode ?? data.trigger ?? 'enter-view');
        if (mode === 'page-scroll') usedTriggerKinds.add('page-scroll');
        else if (mode === 'leave-view') usedTriggerKinds.add('leave-view');
        else usedTriggerKinds.add('enter-view');
      } else if (n.type === 'event.on-key-press') {
        const dir = String(data.direction ?? 'down');
        usedTriggerKinds.add(dir === 'up' ? 'key-up' : 'key-down');
      } else if (n.type === 'source.element') {
        const outgoingPorts = new Set(
          g.connections.filter((connection) => connection.sourceNodeId === n.id)
            .map((connection) => connection.sourcePortId),
        );
        for (const [portId, eventKind] of Object.entries(SOURCE_ELEMENT_EVENT_PORT_TO_KIND)) {
          if (outgoingPorts.has(portId)) usedTriggerKinds.add(eventKind);
        }
        if (outgoingPorts.has('onHoverBoth')) usedTriggerKinds.add('hover-leave');
      } else if (n.type === 'source.component') {
        usedTriggerKinds.add('click');
        usedTriggerKinds.add('hover-enter');
      }

      // Node-specific feature discovery
      if (n.type === 'state.toggle') {
        if (hasNonEmptyString(data.variableId)) {
          hasVariableToggle = true;
        } else {
          usesPrivateToggleMemory = true;
        }
      } else if (n.type === 'state.update') {
        const op = String(data.operation ?? 'set');
        if (op === 'reset') usesStateUpdateReset = true;
        if (op === 'set-property') usesStateUpdateObjectSetProp = true;
      } else if (n.type === 'logic.condition') {
        if (String(data.mode ?? 'compare') === 'regex') {
          usesRegex = true;
        }
      } else if (n.type === 'logic.template') {
        usesTemplateInterpolation = true;
      } else if (n.type === 'logic.text') {
        const tmode = String(data.mode ?? 'template');
        if (tmode === 'format-number' || tmode === 'format-currency') {
          usesTextFormatNumber = true;
        } else {
          usesTemplateInterpolation = true;
        }
      } else if (n.type === 'network.json') {
        const jmode = String(data.mode ?? 'get-field');
        if (jmode !== 'stringify' && jmode !== 'parse') {
          usesJsonGetField = true;
        }
      } else if (n.type === 'action.set-layer') {
        const parsed = parseSetLayerActionsConfig(data);
        if (parsed.mode === 'multi') {
          usesSetLayerMulti = true;
          for (const grp of parsed.config.targets) {
            if (grp.target.targetMode === 'pipeline') {
              usesPipelineTargetMode = true;
            }
            for (const pr of grp.properties) {
              if (pr.property === 'transform') usesTransformActions = true;
              if (pr.property === 'visible') usesSetLayerVisible = true;
              const pRef = (pr as unknown as Record<string, unknown>).pipelineRef;
              if (hasNonEmptyString(pRef)) {
                usesAnyPipelineRef = true;
                if (isOriginRef(pRef)) usesOriginPipelineRef = true;
                if (isStepRef(pRef)) usesStepPipelineRef = true;
              }
            }
          }
        } else if (parsed.mode === 'invalid') {
          usesSetLayerMulti = true;
        } else {
          usesSetLayerLegacy = true;
          const prop = String(data.property ?? 'text');
          if (prop === 'transform') usesTransformActions = true;
          if (prop === 'visible') usesSetLayerVisible = true;
        }
      } else if (n.type === 'action.overlay-toast') {
        const otMode = String(data.mode ?? 'show-toast');
        if (otMode === 'show-toast') usesOverlayShowToast = true;
        else usesOverlayModalDrawer = true;
      } else if (n.type === 'action.system-form') {
        const sysAct = String(data.action ?? 'set-theme');
        if (sysAct === 'set-theme') {
          usesThemeSystemForm = true;
        } else {
          usesNonThemeSystemForm = true;
          if (sysAct === 'clipboard' || sysAct === 'copy-clipboard') {
            usesSystemFormClipboard = true;
          }
          if (sysAct === 'storage' || sysAct.startsWith('storage.') || sysAct.startsWith('storage-')) {
            usesSystemFormStorage = true;
          }
          if (
            sysAct === 'storage'
            || sysAct === 'storage.set'
            || sysAct === 'storage-set'
            || sysAct === 'storage.write'
          ) {
            usesSystemFormStorageWrite = true;
          }
        }
      } else if (n.type === 'action.navigate') {
        const navMode = String(data.mode ?? 'internal');
        if (navMode === 'scroll-to') usesNavigateScrollTo = true;
        else if (navMode !== 'back' && navMode !== 'forward' && navMode !== 'reload' && navMode !== 'url-params') {
          usesNavigateRoute = true;
        }
      } else if (n.type === 'action.media-animation') {
        if (String(data.targetKind ?? 'animation') === 'state-machine') {
          usesMediaStateMachine = true;
        }
      } else if (n.type === 'flow.loop-timer') {
        const ltMode = String(data.mode ?? 'for-each');
        if (ltMode === 'for-each') usesLoopForEach = true;
        else usesLoopTimer = true;
      }
    }

    for (const conn of g.connections) {
      if (!EXEC_ONLY_TARGET_PORTS.has(conn.targetPortId)) {
        hasAnyDataInputEdge = true;
      }
    }
  }

  // Check if any event/source feeds a data edge (meaning its step payload originName/targetLayerId could be read)
  let eventOrSourceHasDataEdge = false;
  if (hasAnyDataInputEdge) {
    for (const g of graphs) {
      for (const conn of g.connections) {
        if (eventOrSourceNodeIds.has(conn.sourceNodeId) && !EXEC_ONLY_TARGET_PORTS.has(conn.targetPortId)) {
          eventOrSourceHasDataEdge = true;
          break;
        }
      }
      if (eventOrSourceHasDataEdge) break;
    }
  }

  const varTypeValues = Object.values(variableTypes);
  const hasDeclaredVariables = varTypeValues.length > 0;
  const hasListVariables = varTypeValues.includes('list');
  const hasObjectVariables = varTypeValues.includes('object');
  const hasPersistedVariables = usesStorage && Object.keys(variablePersist).length > 0;
  const evaluableComputedCount = variableComputedOrder ? variableComputedOrder.length : Object.keys(variableComputed).length;
  const hasComputedVariables = usesComputed && evaluableComputedCount > 0;

  const hasStateMutationNodes =
    hasVariableToggle
    || usedNodeTypes.has('state.increment')
    || usedNodeTypes.has('state.set')
    || usedNodeTypes.has('state.update');

  const hasVariables =
    hasDeclaredVariables
    || hasStateMutationNodes
    || usedNodeTypes.has('state.get')
    || usedNodeTypes.has('event.on-state-change');

  const usesDelay = usedNodeTypes.has('flow.delay');
  const usesHttp = usedNodeTypes.has('network.http');
  const usesExternalData = usedNodeTypes.has('source.external');
  const usesSocket = usedNodeTypes.has('network.socket');
  const usesNetworkSettings = usesLiveHttp && (usesHttp || usesExternalData);

  const usesActionSetVariant = hasVariantTargets && usedNodeTypes.has('action.set-variant');
  const usesActionSetTheme =
    hasThemeAction && (usedNodeTypes.has('action.set-theme') || usesThemeSystemForm);
  const usesActionNavigate = hasNavigation && usedNodeTypes.has('action.navigate');
  const usesActionAnimation =
    hasAnimationAction
    && (usedNodeTypes.has('action.play-animation') || usedNodeTypes.has('action.media-animation'));

  const usesResolveIn =
    usedNodeTypes.has('state.increment')
    || usedNodeTypes.has('state.set')
    || usedNodeTypes.has('state.update')
    || usedNodeTypes.has('logic.branch')
    || usesSetLayerMulti
    || usesSetLayerLegacy
    || usedNodeTypes.has('action.set-visible')
    || usedNodeTypes.has('action.set-text')
    || usedNodeTypes.has('action.set-fill')
    || usesActionSetVariant
    || usesOverlayShowToast
    || usesActionSetTheme
    || (usesNonThemeSystemForm && (usesSystemFormClipboard || (usesStorage && usesSystemFormStorageWrite)))
    || (usesActionNavigate && usesNavigateRoute)
    || (usesActionAnimation && usesMediaStateMachine)
    || usesLoopForEach
    || (usesLiveHttp && usesHttp);

  const usesEvalData = usesResolveIn && hasAnyDataInputEdge;
  const usesHasDynIn =
    usesSetLayerMulti || usesSetLayerLegacy || usedNodeTypes.has('action.set-visible');
  const usesResolvePipelineRef = usesAnyPipelineRef;

  const usesInitialVars =
    hasVariables && (hasComputedVariables || (usedNodeTypes.has('state.update') && usesStateUpdateReset));
  const usesVarTypes =
    hasVariables && (hasPersistedVariables || hasComputedVariables || hasStateMutationNodes);
  const usesVarNameToId =
    hasVariables && (hasComputedVariables || (usesEvalData && usesTemplateInterpolation));
  const usesCoerceVar =
    hasVariables && (hasComputedVariables || usedNodeTypes.has('state.set') || usedNodeTypes.has('state.update'));
  const usesPersistVarValue =
    hasVariables && hasPersistedVariables && (hasStateMutationNodes || hasComputedVariables);
  const usesRecomputeComputedVars =
    hasVariables && hasComputedVariables && hasStateMutationNodes;
  const usesNotifyStateChange =
    hasVariables && usedNodeTypes.has('event.on-state-change') && (hasStateMutationNodes || hasComputedVariables);

  const usesRegexEffective = usesRegex && usesEvalData;
  const usesListHelpers =
    (usesEvalData && usedNodeTypes.has('logic.list'))
    || usesLoopForEach
    || (hasListVariables && usesCoerceVar);
  const usesObjHelpers =
    (usesEvalData && usesJsonGetField)
    || (hasObjectVariables && usesCoerceVar);
  const usesGetNestedVal = usesEvalData && (usedNodeTypes.has('logic.list') || usesJsonGetField);
  const usesSetNestedVal = hasObjectVariables && usedNodeTypes.has('state.update') && usesStateUpdateObjectSetProp;
  const usesNestedPathHelpers = usesGetNestedVal || usesSetNestedVal;

  const usesKeyCombo = usedNodeTypes.has('event.on-key-press');

  const usesTimeouts = usesDelay || hasToastAction;
  const usesAsyncTimers =
    usesDelay || usesLoopTimer || hasToastAction || (usesLiveHttp && (usesHttp || usesExternalData));
  const usesResumeTrigger =
    usesDelay || usesLoopTimer || (usesLiveHttp && (usesHttp || usesExternalData));

  const usesCreateCtx = usedTriggerKinds.size > 0 || usesNotifyStateChange;

  if (usesResumeTrigger) {
    usedTriggerKinds.add('__resume__');
  }

  const usesMemoryStorageRef =
    usesPersistVarValue
    || (usesStorage && (usesSystemFormStorage || (usesEvalData && usedNodeTypes.has('source.context'))));

  const usesRouteRef = (usesActionNavigate && usesNavigateRoute) || (usesEvalData && usedNodeTypes.has('source.context'));
  const usesPageRouteById =
    usesEvalData && (usedNodeTypes.has('source.page') || usedNodeTypes.has('source.context'));
  const usesActivePageId = usedNodeTypes.has('source.page') || usedNodeTypes.has('source.context');
  const usesThemeRef = usesActionSetTheme || (usesEvalData && usedNodeTypes.has('source.context'));
  const usesInstanceComponentById = usesActionSetVariant || usedNodeTypes.has('source.component') || usedNodeTypes.has('source.element');

  const usesNodeInitialVisible = usesSetLayerVisible || usedNodeTypes.has('action.set-visible');

  const usesBuildOrigin =
    usesPipelineTargetMode
    || usesOriginPipelineRef
    || usesStepPipelineRef
    || usesPrivateToggleMemory
    || eventOrSourceHasDataEdge;

  const usesNodeMeta =
    usesBuildOrigin
    || (usesEvalData && usedNodeTypes.has('source.element'))
    || usesSetLayerMulti
    || usesSetLayerLegacy;

  const usesCloneCtx =
    usedNodeTypes.has('source.page')
    || usedNodeTypes.has('source.context')
    || usedNodeTypes.has('source.component')
    || usedNodeTypes.has('source.element')
    || usedNodeTypes.has('source.external')
    || Array.from(usedNodeTypes).some((t) => t.startsWith('event.'))
    || usedNodeTypes.has('state.toggle')
    || usedNodeTypes.has('state.increment')
    || usedNodeTypes.has('state.set')
    || usedNodeTypes.has('state.update')
    || usedNodeTypes.has('logic.branch')
    || usesSetLayerMulti
    || usesSetLayerLegacy
    || usedNodeTypes.has('action.set-visible')
    || usedNodeTypes.has('action.set-text')
    || usedNodeTypes.has('action.set-fill')
    || usesActionSetVariant
    || usedNodeTypes.has('action.overlay-toast')
    || usesActionSetTheme
    || usesNonThemeSystemForm
    || usesActionNavigate
    || usesActionAnimation
    || usesDelay
    || usesLoopForEach
    || usesLoopTimer
    || usedNodeTypes.has('flow.control')
    || usesHttp
    || usesSocket;

  const usesResolveTargetId =
    usesSetLayerLegacy
    || usedNodeTypes.has('action.set-visible')
    || usedNodeTypes.has('action.set-text')
    || usedNodeTypes.has('action.set-fill')
    || usesActionSetVariant
    || usesOverlayModalDrawer
    || (usesNonThemeSystemForm && needsDomTargetLookup)
    || (usesActionNavigate && usesNavigateScrollTo)
    || (usesActionAnimation && usesMediaStateMachine);

  const usesResolveTargetSelector = usesSetLayerMulti || usesResolveTargetId;

  const usesTargetNodeIdParam =
    usedNodeTypes.has('event.on-click')
    || usedNodeTypes.has('event.on-hover')
    || usedNodeTypes.has('event.on-input')
    || usedNodeTypes.has('event.on-drag')
    || usedNodeTypes.has('event.on-scroll-view')
    || usedNodeTypes.has('source.element')
    || usedNodeTypes.has('source.component');

  const usesExtraPayloadParam =
    usedTriggerKinds.has('resize')
    || usedTriggerKinds.has('page-scroll')
    || usedTriggerKinds.has('element-scroll')
    || Array.from(usedTriggerKinds).some((kind) =>
      kind.startsWith('input-') || kind.startsWith('drag-') || kind.startsWith('key-'),
    )
    || usedNodeTypes.has('event.on-input')
    || usedNodeTypes.has('event.on-drag')
    || usedNodeTypes.has('event.on-key-press');

  return {
    usedNodeTypes,
    usedTriggerKinds,
    hasVariables,
    hasDeclaredVariables,
    hasListVariables,
    hasObjectVariables,
    hasComputedVariables,
    hasPersistedVariables,
    usesInitialVars,
    usesVarTypes,
    usesVarNameToId,
    usesCoerceVar,
    usesPersistVarValue,
    usesRecomputeComputedVars,
    usesNotifyStateChange,
    usesRegex: usesRegexEffective,
    usesListHelpers,
    usesObjHelpers,
    usesGetNestedVal,
    usesSetNestedVal,
    usesNestedPathHelpers,
    usesSetLayerMulti,
    usesSetLayerLegacy,
    usesSetLayerVisible,
    usesNodeInitialVisible,
    usesSetLayerTimingFns: hasSetLayerTimingFns && (usesSetLayerMulti || usesSetLayerLegacy),
    usesTransformActions,
    usesKeyCombo,
    usesDelay,
    usesLoopTimer,
    usesLoopForEach,
    usesTimeouts,
    usesAsyncTimers,
    usesResumeTrigger,
    usesHttp,
    usesExternalData,
    usesSocket,
    usesNetworkSettings,
    usesMemoryStorageRef,
    usesRouteRef,
    usesPageRouteById,
    usesActivePageId,
    usesThemeRef,
    usesPrivateToggleMemory,
    usesOnceEvents,
    usesBakedFrames,
    usesInstanceComponentById,
    usesNodeMeta,
    usesBuildOrigin,
    usesCreateCtx,
    usesCloneCtx,
    usesTextFormatNumber: usesTextFormatNumber && usesEvalData,
    usesTemplateInterpolation: usesTemplateInterpolation && usesEvalData,
    usesThemeSystemForm,
    usesNonThemeSystemForm,
    usesSystemFormStorage,
    usesSystemFormClipboard,
    usesActionSetVariant,
    usesActionSetTheme,
    usesActionNavigate,
    usesNavigateScrollTo,
    usesNavigateRoute,
    usesActionAnimation,
    usesMediaStateMachine,
    usesOverlayShowToast,
    usesOverlayModalDrawer,
    usesEvalData,
    usesResolveIn,
    usesHasDynIn,
    usesResolvePipelineRef,
    usesResolveTargetSelector,
    usesResolveTargetId,
    usesTargetNodeIdParam,
    usesExtraPayloadParam,
  };
}
