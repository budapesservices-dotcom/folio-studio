import { sanitizeProjectNetworkSecrets } from '../../core/document/networkSecrets';
import type { FolioPage, FolioProject } from '../../core/document/types';
import { analyzeReactLogicUsage } from '../codegen/reactLogicUsageAnalyzer';
import {
  emitLogicLayerTimingFnsLines,
  getActiveBuiltInPageLogicGraphs,
  graphsUseComputed,
  graphsUseLiveHttp,
  graphsUseStorage,
} from './codegenHelpers';
import { emitComputedExprEvaluatorLines } from './computedExpr';
import {
  buildLayerCssTimingFunction,
  normalizeSetLayerEasing,
  normalizeTransitionDurationMs,
  resolveLayerSpringParams,
} from './layerTransition';
import {
  compilePageLogicRuntimeConfig,
  discoverDynamicReactTargets,
} from './parity';
import { emitReactLogicDrainQueueLines } from './reactLogicQueueEmitter';
import { emitReactLogicRunTriggerHelpersLines } from './reactLogicRuntimeHelpers';
import { parseSetLayerActionsConfig } from './setLayerActions';
import { emitPointerLocalCoordinatesHelperLines, emitPointerPageCoordinatesHelperLines } from './pointerCoordinatesCodegen';
import { emitLogicEventSchedulerHelperLines } from './eventSchedulerCodegen';

export const REACT_LOGIC_OVERRIDE_TYPE =
  '{ visible?: boolean; text?: string; fill?: string; opacity?: number; transform?: string; transformOrigin?: string; imageUrl?: string; disabled?: boolean; transitionMs?: number; transitionCss?: string; propTransitions?: Record<string, string>; clearAnimation?: boolean; variants?: Record<string, string> }';

export const REACT_LOGIC_EVENT_KIND_UNION =
  '"click" | "double-click" | "click-outside" | "hover-enter" | "hover-leave" | "input-change" | "input-focus" | "input-blur" | "input-submit" | "key-down" | "key-up" | "drag-start" | "drag-move" | "drag-drop" | "pointer-move" | "enter-view" | "leave-view" | "element-scroll"';

export interface ReactPageLogicPlan {
  readonly hasLogic: boolean;
  readonly needsUseEffect: boolean;
  readonly hasNavigation: boolean;
  readonly hasToastAction: boolean;
  readonly hookLines: readonly string[];
  getNodeEventAttrs(nodeId: string): string[];
  hasDynamicOverride(nodeId: string): boolean;
  hasDynamicVisible(nodeId: string): boolean;
  hasDynamicText(nodeId: string): boolean;
  hasDynamicFill(nodeId: string): boolean;
  hasDynamicOpacity(nodeId: string): boolean;
  hasDynamicTransform(nodeId: string): boolean;
  hasDynamicImage(nodeId: string): boolean;
  hasDynamicDisabled(nodeId: string): boolean;
  hasDynamicTransition(nodeId: string): boolean;
  hasDynamicVariant(nodeId: string, axisId?: string): boolean;
  hasScopedChildLogic(instanceIdPrefix: string): boolean;
  hasClickInteraction(nodeId: string): boolean;
  hasDoubleClickInteraction(nodeId: string): boolean;
}

/**
 * Generates clean, strict-TypeScript React `useState`/`useEffect` state
 * bindings and scoped-pipeline event handlers for pages containing active
 * Node Logic graphs. Shares full parity with `PrototypeRuntime` and Live
 * Preview (Scoped Data Pipeline, Private target+frame+instance memory, Baked
 * Logic Frames, Component-Scoped per-instance graphs, 31 primary nodes +
 * legacy v1 nodes, zero secrets).
 *
 * Returns `hasLogic: false` for static pages so generated TSX stays unchanged.
 */
export function buildReactPageLogicPlan(
  inputProject: FolioProject,
  page: FolioPage,
): ReactPageLogicPlan {
  const project = sanitizeProjectNetworkSecrets(inputProject);
  const graphs = getActiveBuiltInPageLogicGraphs(project, page.id);
  if (graphs.length === 0) {
    return {
      hasLogic: false,
      needsUseEffect: false,
      hasNavigation: false,
      hasToastAction: false,
      hookLines: [],
      getNodeEventAttrs: () => [],
      hasDynamicOverride: () => false,
      hasDynamicVisible: () => false,
      hasDynamicText: () => false,
      hasDynamicFill: () => false,
      hasDynamicOpacity: () => false,
      hasDynamicTransform: () => false,
      hasDynamicImage: () => false,
      hasDynamicDisabled: () => false,
      hasDynamicTransition: () => false,
      hasDynamicVariant: () => false,
      hasScopedChildLogic: () => false,
      hasClickInteraction: () => false,
      hasDoubleClickInteraction: () => false,
    };
  }

  const config = compilePageLogicRuntimeConfig(project, page, graphs);
  const targets = discoverDynamicReactTargets(project, page, graphs);
  const pointerMoveNodeKeys = config.graphs.flatMap((graph) =>
    graph.nodes
      .filter((node) => node.type === 'event.on-pointer-move')
      .map((node) => ({
        key: `${graph.id}:${graph.instanceId ?? ''}:${node.id}`,
        scheduled:
          (typeof node.data.debounceMs === 'number' && node.data.debounceMs > 0) ||
          (typeof node.data.throttleMs === 'number' && node.data.throttleMs > 0),
      })),
  );
  const scheduledPointerMoveNodeKeys = pointerMoveNodeKeys.filter((item) => item.scheduled).map((item) => item.key);
  const framePointerMoveNodeKeys = pointerMoveNodeKeys.filter((item) => !item.scheduled).map((item) => item.key);

  const nodeInitialVisible: Record<string, boolean> = {};
  const instanceComponentById: Record<string, string> = {};
  for (const [id, meta] of Object.entries(config.nodeMeta).sort(([left], [right]) =>\n    left < right ? -1 : left > right ? 1 : 0,\n  )) {
    nodeInitialVisible[id] = meta.visible;
    if (meta.componentId) {
      instanceComponentById[id] = meta.componentId;
    }
  }

  const setLayerTimingFnByNodeId: Record<string, string> = {};
  for (const g of config.graphs) {
    for (const n of g.nodes) {
      if (n.type === 'action.set-layer') {
        const parsedMulti = parseSetLayerActionsConfig(n.data);
        if (parsedMulti.mode === 'multi') {
          for (const group of parsedMulti.config.targets) {
            for (const prop of group.properties) {
              const durMs = normalizeTransitionDurationMs(prop.transitionMs);
              if (durMs > 0) {
                const easing = normalizeSetLayerEasing(prop.transitionEasing);
                const spring = easing === 'spring'
                  ? resolveLayerSpringParams(prop as unknown as Record<string, unknown>)
                  : undefined;
                const cssTiming = buildLayerCssTimingFunction(easing, spring, durMs);
                setLayerTimingFnByNodeId[`${g.id}::${n.id}::${group.id}::${prop.id}`] = cssTiming;
                if (!Object.prototype.hasOwnProperty.call(setLayerTimingFnByNodeId, `${n.id}::${group.id}::${prop.id}`)) {
                  setLayerTimingFnByNodeId[`${n.id}::${group.id}::${prop.id}`] = cssTiming;
                }
              }
            }
          }
        } else if (parsedMulti.mode === 'legacy') {
          const durMs = normalizeTransitionDurationMs(n.data.transitionMs);
          if (durMs > 0) {
            const easing = normalizeSetLayerEasing(n.data.transitionEasing);
            const spring = easing === 'spring' ? resolveLayerSpringParams(n.data) : undefined;
            const cssTiming = buildLayerCssTimingFunction(easing, spring, durMs);
            setLayerTimingFnByNodeId[`${g.id}::${n.id}`] = cssTiming;
            if (!Object.prototype.hasOwnProperty.call(setLayerTimingFnByNodeId, n.id)) {
              setLayerTimingFnByNodeId[n.id] = cssTiming;
            }
          }
        }
      }
    }
  }

  const overrideType = REACT_LOGIC_OVERRIDE_TYPE;
  const varValType = 'string | number | boolean | unknown[] | Record<string, unknown>';
  const graphArrayType =
    'Array<{ id: string; instanceId?: string; nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>; connections: Array<{ sourceNodeId: string; sourcePortId: string; targetNodeId: string; targetPortId: string }>; bakedFrames: Array<{ id: string; title: string; childNodeIds: string[]; compiledPlan: { entryNodeIds: string[]; steps: Array<{ nodeId: string; nextByPort: Record<string, Array<{ targetNodeId: string; targetPort: string }>>; dataInputs: Record<string, { sourceNodeId: string; sourcePort: string }> }> } }> }>';
  const nodeMetaType =
    'Record<string, { name: string; type: string; visible: boolean; display: string; text?: string; fill?: string; opacity?: number; transformOrigin?: string; componentId?: string; instanceId?: string; variantSelection?: Record<string, string>; baseText?: string; baseFill?: string; baseStroke?: string; baseVisible?: boolean; lockText?: boolean; lockFill?: boolean; lockStroke?: boolean; lockVisible?: boolean; animationIds?: string[]; children?: Array<{ id: string; name: string; type: string }> }>';
  const triggerKindUnion =
    '"click" | "double-click" | "click-outside" | "hover-enter" | "hover-leave" | "input-change" | "input-focus" | "input-blur" | "input-submit" | "drag-start" | "drag-move" | "drag-drop" | "pointer-move" | "enter-view" | "leave-view" | "page-scroll" | "element-scroll" | "resize" | "page-load" | "key-down" | "key-up" | "__resume__"';
  const hasEventScheduling = config.graphs.some((graph) => graph.nodes.some((node) => node.type.startsWith('event.') && ((typeof node.data.debounceMs === 'number' && node.data.debounceMs > 0) || (typeof node.data.throttleMs === 'number' && node.data.throttleMs > 0))));
  const usesStorage = graphsUseStorage(graphs);
  const usesComputed = graphsUseComputed(graphs);
  const usesLiveHttp = graphsUseLiveHttp(graphs);
  const needsDomTargetLookup = config.graphs.some((g) =>
    g.nodes.some((n) => {
      if (n.type === 'action.navigate' && String(n.data?.mode ?? '') === 'scroll-to') return true;
      if (n.type === 'action.system-form') {
        const act = String(n.data?.action ?? '');
        return act === 'focus' || act === 'focus-input' || act === 'blur' || act === 'blur-input' || act === 'reset-form';
      }
      return false;
    }),
  );
  const needsFindFolioEl =
    targets.clickOutsideNodes.size > 0
    || targets.scrollViewTargets.size > 0
    || targets.hasPointerMove
    || needsDomTargetLookup;

  const hasScopedComputedNames = Object.keys(config.variableScopedNameToId).length > 0;
  const flags = analyzeReactLogicUsage({
    graphs: config.graphs,
    variableTypes: config.variableTypes,
    variablePersist: config.variablePersist,
    variableComputed: config.variableComputed,
    variableComputedOrder: config.variableComputedOrder,
    hasSetLayerTimingFns: Object.keys(setLayerTimingFnByNodeId).length > 0,
    hasToastAction: targets.hasToastAction,
    hasThemeAction: targets.hasThemeAction,
    hasNavigation: targets.hasNavigation,
    hasAnimationAction: targets.hasAnimationAction,
    hasVariantTargets: targets.variantTargets.size > 0,
    usesLiveHttp,
    usesStorage,
    usesComputed,
    needsDomTargetLookup,
    needsFindFolioEl,
  });

  const pipelineOriginType =
    '{ layerId: string; name: string; type: string; instanceId?: string; animationIds: string[]; children: Array<{ id: string; name: string; type: string }> }';
  const pipelineCtxType =
    `{ executionId: string; eventKind: string; origin: ${pipelineOriginType} | null; steps: Record<string, Record<string, unknown>> }`;

  const triggerKindParam = flags.usedTriggerKinds.size > 0
    ? `triggerKind: ${triggerKindUnion}`
    : `_triggerKind: ${triggerKindUnion}`;
  const targetNodeParam = flags.usesTargetNodeIdParam
    ? 'targetNodeId?: string'
    : '_targetNodeId?: string';
  const extraPayloadParam = flags.usesExtraPayloadParam
    ? 'extraPayload?: Record<string, unknown>'
    : '_extraPayload?: Record<string, unknown>';
  const resumeStepParam = flags.usesResumeTrigger || hasEventScheduling || targets.hasPointerMove
    ? `, resumeStep?: { graphId: string; nodeId: string; outPortId: string; ctx: ${pipelineCtxType}; eventScheduled?: boolean; initPayload?: Record<string, unknown> }`
    : '';
  const onlyNodeKeysParam = targets.hasPointerMove ? ', onlyNodeKeys?: readonly string[]' : '';

  const hookLines: string[] = [
    ...(flags.usesInitialVars
      ? [`  const logicInitialVars: Record<string, ${varValType}> = ${JSON.stringify(config.variableInitialValues)};`]
      : []),
    ...(flags.usesVarTypes
      ? [`  const logicVarTypes: Record<string, string> = ${JSON.stringify(config.variableTypes)};`]
      : []),
    ...(flags.usesVarNameToId
      ? [`  const logicVarNameToId: Record<string, string> = ${JSON.stringify(config.variableNameToId)};`]
      : []),
    ...(flags.hasPersistedVariables
      ? [`  const logicVarPersist: Record<string, "local" | "session"> = ${JSON.stringify(config.variablePersist)};`]
      : []),
    ...(flags.hasComputedVariables
      ? [
          `  const logicVarComputed: Record<string, string> = ${JSON.stringify(config.variableComputed)};`,
          `  const logicComputedOrder: readonly string[] = ${JSON.stringify(config.variableComputedOrder)};`,
          ...(hasScopedComputedNames
            ? [`  const logicVarScopedNameToId: Record<string, Record<string, string>> = ${JSON.stringify(config.variableScopedNameToId)};`]
            : []),
          ...emitComputedExprEvaluatorLines('ts', '  '),
        ]
      : []),
    ...(flags.usesNetworkSettings
      ? [
          `  const logicNetworkSettingsByGraphId: Record<string, { baseUrl?: string; authSecretRef?: string; globalHeaders?: Record<string, string> }> = ${JSON.stringify(config.networkSettingsByGraphId)};`,
        ]
      : []),
    ...(flags.hasVariables
      ? flags.hasPersistedVariables || flags.hasComputedVariables
        ? [
            `  const [logicState, setLogicState] = useState<Record<string, ${varValType}>>(() => {`,
            `    const init: Record<string, ${varValType}> = { ...${JSON.stringify(config.variables)} };`,
            ...(flags.hasPersistedVariables
              ? [
                  '    for (const [vid, scope] of Object.entries(logicVarPersist)) {',
                  '      const vt = logicVarTypes[vid];',
                  '      if (!vt || typeof window === "undefined") continue;',
                  '      try {',
                  '        const raw = (scope === "session" ? window.sessionStorage : window.localStorage).getItem(`folio:var:${vid}`);',
                  '        if (raw !== null) {',
                  '          let parsed: unknown = raw;',
                  '          try { parsed = JSON.parse(raw); } catch { parsed = raw; }',
                  '          if (vt === "number") { const n = Number(parsed); if (Number.isFinite(n)) init[vid] = n; }',
                  '          else if (vt === "boolean") init[vid] = typeof parsed === "string" ? (parsed.trim().toLowerCase() !== "" && parsed.trim().toLowerCase() !== "false" && parsed.trim().toLowerCase() !== "0") : Boolean(parsed);',
                  '          else if (vt === "string") init[vid] = parsed == null ? "" : String(parsed);',
                  '          else if (vt === "list" && Array.isArray(parsed)) init[vid] = parsed;',
                  '          else if (vt === "object" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) init[vid] = parsed as Record<string, unknown>;',
                  '        }',
                  '      } catch { /* fallback to initial */ }',
                  '    }',
                ]
              : []),
            ...(flags.hasComputedVariables
              ? [
                  '    for (const cid of logicComputedOrder) {',
                  '      const ct = logicVarTypes[cid];',
                  '      const expr = logicVarComputed[cid];',
                  '      if (!ct || !expr) continue;',
                  ...(hasScopedComputedNames
                    ? [
                        '      const sepIdx = cid.lastIndexOf("::");',
                        '      const scopeMap = sepIdx > 0 ? logicVarScopedNameToId[cid.slice(0, sepIdx)] : undefined;',
                        '      const ev = evalComputedExpr(expr, init, logicVarNameToId, scopeMap);',
                      ]
                    : ['      const ev = evalComputedExpr(expr, init, logicVarNameToId);']),
                  '      if (!ev.ok) continue;',
                  '      const raw = ev.value;',
                  `      const nextC: ${varValType} = ct === "string" ? (raw == null ? "" : String(raw)) : ct === "number" ? (Number.isFinite(Number(raw)) ? Number(raw) : (typeof init[cid] === "number" ? init[cid] : 0)) : ct === "boolean" ? (typeof raw === "string" ? (raw.trim().toLowerCase() !== "" && raw.trim().toLowerCase() !== "false" && raw.trim().toLowerCase() !== "0") : Boolean(raw)) : ct === "list" ? (Array.isArray(raw) ? [...raw] : (Array.isArray(init[cid]) ? init[cid] : [])) : ct === "object" ? (raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : (init[cid] ?? {})) : (init[cid] ?? "");`,
                  '      if (JSON.stringify(nextC) !== JSON.stringify(init[cid])) {',
                  '        init[cid] = nextC;',
                  ...(flags.hasPersistedVariables
                    ? [
                        '        const pScope = logicVarPersist[cid];',
                        '        if (pScope && typeof window !== "undefined") { try { (pScope === "session" ? window.sessionStorage : window.localStorage).setItem(`folio:var:${cid}`, JSON.stringify(nextC)); } catch { /* ignore */ } }',
                      ]
                    : []),
                  '      }',
                  '    }',
                ]
              : []),
            '    return init;',
            '  });',
          ]
        : [`  const [logicState, setLogicState] = useState<Record<string, ${varValType}>>(${JSON.stringify(config.variables)});`]
      : []),
    `  const [logicOverrides, setLogicOverrides] = useState<Record<string, ${overrideType}>>({});`,
    ...(targets.hasToastAction
      ? ['  const [logicToasts, setLogicToasts] = useState<Array<{ id: string; message: string; tone: string }>>([]);']
      : []),
    ...(flags.hasVariables
      ? [`  const logicStateRef = React.useRef<Record<string, ${varValType}>>(logicState);`]
      : []),
    `  const logicOverridesRef = React.useRef<Record<string, ${overrideType}>>(logicOverrides);`,
    ...(flags.usesSetLayerLegacy || flags.usesSetLayerMulti
      ? ['  const logicHoverRevertRef = React.useRef<Record<string, { value: unknown; transformOrigin?: string | null }>>({});']
      : []),
    ...(flags.usesRouteRef
      ? [`  const logicRouteRef = React.useRef<string>(${JSON.stringify(config.activeRoute)});`]
      : []),
    ...(flags.usesThemeRef
      ? [`  const logicThemeRef = React.useRef<string>(${JSON.stringify(config.activeThemeId)});`]
      : []),
    ...(flags.usesPrivateToggleMemory
      ? ['  const logicPrivateMemoryRef = React.useRef<Record<string, boolean>>({});']
      : []),
    ...(flags.usesMemoryStorageRef
      ? ['  const logicMemoryStorageRef = React.useRef<{ local: Record<string, string>; session: Record<string, string> }>({ local: {}, session: {} });']
      : []),
    ...(flags.usesOnceEvents
      ? ['  const logicFiredOnceRef = React.useRef<Record<string, boolean>>({});']
      : []),
    ...(hasEventScheduling ? ['  const logicEventSchedulerRef = React.useRef(createLogicEventSchedulerState());'] : []),
    ...(flags.usesCreateCtx
      ? ['  const logicExecCounterRef = React.useRef<number>(0);']
      : []),
    ...(flags.usesLoopTimer
      ? ['  const logicTimersRef = React.useRef<Record<string, ReturnType<typeof setInterval>>>({});']
      : []),
    ...(flags.usesTimeouts
      ? ['  const logicTimeoutsRef = React.useRef<Set<ReturnType<typeof setTimeout>>>(new Set());']
      : []),
    ...(flags.usesHttp
      ? ['  const logicHttpResponsesRef = React.useRef<Record<string, { data: unknown; status: number; ok: boolean; simulated?: boolean; mode?: "live" | "simulated"; diagnostic?: string; error?: string }>>({});']
      : []),
    ...(flags.usesExternalData
      ? ['  const logicExternalDataRef = React.useRef<Record<string, { data: unknown[]; count: number; status: number; ok: boolean; simulated?: boolean; mode?: "live" | "simulated"; diagnostic?: string; error?: string }>>({});']
      : []),
    ...(flags.usesAsyncTimers || hasEventScheduling
      ? ['  const logicMountedRef = React.useRef<boolean>(true);']
      : []),
    `  const logicGraphs: ${graphArrayType} = ${JSON.stringify(config.graphs)};`,
    ...(flags.usesNodeMeta
      ? [`  const logicNodeMeta: ${nodeMetaType} = ${JSON.stringify(config.nodeMeta)};`]
      : []),
    ...(flags.usesNodeInitialVisible
      ? [`  const logicInitialVisible: Record<string, boolean> = ${JSON.stringify(nodeInitialVisible)};`]
      : []),
    ...(flags.usesInstanceComponentById
      ? [`  const logicInstanceComponentById: Record<string, string> = ${JSON.stringify(instanceComponentById)};`]
      : []),
    ...(flags.usesPageRouteById
      ? [`  const logicPageRouteById: Record<string, string> = ${JSON.stringify(config.pageRouteById)};`]
      : []),
    ...(flags.usesActivePageId
      ? [`  const logicActivePageId = ${JSON.stringify(config.activePageId)};`]
      : []),
    ...(flags.usesActionSetVariant
      ? [
          `  const logicVariantLabels: Record<string, Record<string, Record<string, string>>> = ${JSON.stringify(config.variantLabels)};`,
        ]
      : []),
    ...(flags.usesActionSetTheme
      ? [`  const logicThemeSlugById: Record<string, string> = ${JSON.stringify(config.themeSlugById)};`]
      : []),
    ...(flags.usesActionAnimation
      ? [`  const logicAnimationClassById: Record<string, string> = ${JSON.stringify(config.animationClassById)};`]
      : []),
    ...(needsFindFolioEl
      ? [
          '  const findFolioEl = (id: string, instanceId?: string | null): Element | null => {',
          '    if (!id || typeof document === "undefined") return null;',
          '    const list = document.querySelectorAll("[data-folio-id]");',
          '    if (instanceId) { for (let i = 0; i < list.length; i += 1) { if (list[i].getAttribute("data-folio-id") !== instanceId) continue; if (instanceId === id) return list[i]; const nested = list[i].querySelectorAll("[data-folio-id]"); for (let j = 0; j < nested.length; j += 1) { const nestedId = nested[j].getAttribute("data-folio-id") || ""; if (nestedId === id || nestedId.endsWith("__" + id) || nestedId.endsWith("::" + id)) return nested[j]; } } }',
          '    for (let i = 0; i < list.length; i += 1) { if (list[i].getAttribute("data-folio-id") === id) return list[i]; }',
          '    return null;',
          '  };',
        ]
      : []),
    ...(hasEventScheduling ? emitLogicEventSchedulerHelperLines('  ', true) : []),
    ...(targets.hasPointerMove ? [
      ...emitPointerLocalCoordinatesHelperLines('  ', true),
      ...emitPointerPageCoordinatesHelperLines('  ', true),
    ] : []),
    ...(flags.usesSetLayerTimingFns
      ? emitLogicLayerTimingFnsLines(setLayerTimingFnByNodeId, '  ')
      : []),
    '',
    `  const runLogicTrigger = (${triggerKindParam}, ${targetNodeParam}, ${extraPayloadParam}${resumeStepParam}${onlyNodeKeysParam}) => {`,
    ...(flags.hasVariables
      ? [`    const nextVars: Record<string, ${varValType}> = { ...logicStateRef.current };`]
      : []),
    `    const nextOverrides: Record<string, ${overrideType}> = { ...logicOverridesRef.current };`,
    ...(flags.usesTransformActions
      ? ['    const transformedInPass = new Set<string>();']
      : []),
    ...(flags.usesPrivateToggleMemory
      ? ['    const privateMemory = logicPrivateMemoryRef.current;']
      : []),
    ...(flags.usesOnceEvents
      ? ['    const firedOnce = logicFiredOnceRef.current;']
      : []),
    ...(targets.hasToastAction
      ? ['    const emittedToasts: Array<{ id: string; message: string; tone: string }> = [];']
      : []),
    `    const maxSteps = ${config.maxSteps};`,
    ...emitReactLogicRunTriggerHelpersLines({ varValType, usesStorage, hasScopedComputedNames, hasEventScheduling, flags }),
    ...emitReactLogicDrainQueueLines({
      varValType,
      usesStorage,
      usesLiveHttp,
      needsDomTargetLookup,
      needsFindFolioEl,
      hasToastAction: targets.hasToastAction,
      hasEventScheduling,
      flags,
    }),
    '    drainQueue(queue);',
    ...(flags.hasVariables ? ['    logicStateRef.current = nextVars;'] : []),
    '    logicOverridesRef.current = nextOverrides;',
    ...(flags.hasVariables ? ['    setLogicState(nextVars);'] : []),
    '    setLogicOverrides(nextOverrides);',
    ...(targets.hasToastAction
      ? [
          '    if (emittedToasts.length > 0) {',
          '      setLogicToasts((prev) => [...prev, ...emittedToasts].slice(-5));',
          '      if (typeof setTimeout === "function") {',
          '        const emittedIds = new Set(emittedToasts.map((t) => t.id));',
          '        const toastTid = setTimeout(() => {',
          '          logicTimeoutsRef.current.delete(toastTid);',
          '          if (logicMountedRef.current) setLogicToasts((prev) => prev.filter((t) => !emittedIds.has(t.id)));',
          '        }, 3200);',
          '        logicTimeoutsRef.current.add(toastTid);',
          '      }',
          '    }',
        ]
      : []),
    '  };',
  ];

  const needsUseEffect =
    targets.hasPageLoad
    || targets.hasKeyPress
    || targets.hasResize
    || targets.hasPageScroll
    || targets.clickOutsideNodes.size > 0
    || targets.scrollViewTargets.size > 0
    || targets.hasPointerMove
    || flags.usesAsyncTimers
    || hasEventScheduling;

  if (flags.usesAsyncTimers || hasEventScheduling) {
    const cleanupParts: string[] = ['logicMountedRef.current = false;'];
    if (hasEventScheduling) cleanupParts.push('clearLogicEventScheduler(logicEventSchedulerRef.current);');
    if (flags.usesLoopTimer) {
      cleanupParts.push('Object.values(logicTimersRef.current).forEach((id) => clearInterval(id)); logicTimersRef.current = {};');
    }
    if (flags.usesTimeouts) {
      cleanupParts.push('logicTimeoutsRef.current.forEach((id) => clearTimeout(id)); logicTimeoutsRef.current.clear();');
    }
    hookLines.push(
      `  useEffect(() => { logicMountedRef.current = true; return () => { ${cleanupParts.join(' ')} }; }, []);`,
    );
  }
  if (targets.hasPageLoad) {
    hookLines.push('  useEffect(() => { runLogicTrigger("page-load"); }, []);');
  }
  if (targets.hasKeyPress) {
    hookLines.push(
      '  useEffect(() => { const onDown = (ev: KeyboardEvent) => runLogicTrigger("key-down", undefined, { key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey }); const onUp = (ev: KeyboardEvent) => runLogicTrigger("key-up", undefined, { key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey }); window.addEventListener("keydown", onDown); window.addEventListener("keyup", onUp); return () => { window.removeEventListener("keydown", onDown); window.removeEventListener("keyup", onUp); }; }, []);',
    );
  }
  if (targets.clickOutsideNodes.size > 0) {
    hookLines.push(
      `  useEffect(() => { const watchedIds = ${JSON.stringify(Array.from(targets.clickOutsideNodes))}; const onDocClick = (ev: MouseEvent) => { const tgt = ev.target as Node | null; for (const wid of watchedIds) { const el = findFolioEl(wid); if (el && tgt !== el && !el.contains(tgt)) runLogicTrigger("click-outside", wid); } }; document.addEventListener("click", onDocClick); return () => document.removeEventListener("click", onDocClick); }, []);`,
    );
  }
  if (targets.hasResize) {
    hookLines.push(
      '  useEffect(() => { const onResize = () => runLogicTrigger("resize", undefined, { width: window.innerWidth || 0, height: window.innerHeight || 0 }); window.addEventListener("resize", onResize); return () => window.removeEventListener("resize", onResize); }, []);',
    );
  }
  if (targets.hasPageScroll) {
    hookLines.push(
      '  useEffect(() => { const onScroll = () => runLogicTrigger("page-scroll", undefined, { scrollY: window.scrollY || 0 }); window.addEventListener("scroll", onScroll); return () => window.removeEventListener("scroll", onScroll); }, []);',
    );
  }
  if (targets.hasPointerMove) {
    hookLines.push(
      `  useEffect(() => {
    const scheduledPointerNodeKeys: readonly string[] = ${JSON.stringify(scheduledPointerMoveNodeKeys)};
    const framePointerNodeKeys: readonly string[] = ${JSON.stringify(framePointerMoveNodeKeys)};
    let pendingFrame = 0;
    let latestEvent: PointerEvent | null = null;
    const dispatchPointer = (ev: PointerEvent, onlyNodeKeys: readonly string[]) => {
      const width = Math.max(1, window.innerWidth || 1);
      const height = Math.max(1, window.innerHeight || 1);
      const x = Number.isFinite(ev.clientX) ? ev.clientX : 0;
      const y = Number.isFinite(ev.clientY) ? ev.clientY : 0;
      const normalizedX = Math.max(0, Math.min(1, x / width));
      const normalizedY = Math.max(0, Math.min(1, y / height));
      runLogicTrigger("pointer-move", undefined, { x, y, clientX: x, clientY: y, normalizedX, normalizedY, centeredX: normalizedX * 2 - 1, centeredY: normalizedY * 2 - 1, viewportWidth: width, viewportHeight: height, pointerType: ev.pointerType || "mouse", isPrimary: ev.isPrimary !== false, buttons: Number.isFinite(ev.buttons) ? ev.buttons : 0, timeStamp: Number.isFinite(ev.timeStamp) ? ev.timeStamp : 0 }, undefined, onlyNodeKeys);
    };
    const flushPointer = () => {
      pendingFrame = 0;
      const ev = latestEvent;
      latestEvent = null;
      if (ev && framePointerNodeKeys.length > 0) dispatchPointer(ev, framePointerNodeKeys);
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (scheduledPointerNodeKeys.length > 0) dispatchPointer(ev, scheduledPointerNodeKeys);
      if (framePointerNodeKeys.length > 0) {
        latestEvent = ev;
        if (pendingFrame === 0) pendingFrame = window.requestAnimationFrame(flushPointer);
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      if (pendingFrame !== 0) window.cancelAnimationFrame(pendingFrame);
      latestEvent = null;
    };
  }, []);`,
    );
  }
  if (targets.scrollViewTargets.size > 0) {
    hookLines.push(
      `  useEffect(() => { if (typeof IntersectionObserver !== "function") return; const watchedIds = ${JSON.stringify(Array.from(targets.scrollViewTargets))}; const observers: IntersectionObserver[] = []; for (const wid of watchedIds) { const el = findFolioEl(wid); if (!el) continue; const obs = new IntersectionObserver((entries) => { for (const ent of entries) runLogicTrigger(ent.isIntersecting ? "enter-view" : "leave-view", wid); }); obs.observe(el); observers.push(obs); } return () => observers.forEach((obs) => obs.disconnect()); }, []);`,
    );
  }
  hookLines.push('');

  return {
    hasLogic: true,
    needsUseEffect,
    hasNavigation: targets.hasNavigation,
    hasToastAction: targets.hasToastAction,
    hookLines,
    getNodeEventAttrs(nodeId: string): string[] {
      const attrs: string[] = [];
      if (targets.clickNodes.has(nodeId)) {
        attrs.push(`onClick={() => runLogicTrigger("click", ${JSON.stringify(nodeId)})}`);
      }
      if (targets.doubleClickNodes.has(nodeId)) {
        attrs.push(`onDoubleClick={() => runLogicTrigger("double-click", ${JSON.stringify(nodeId)})}`);
      }
      if (targets.hoverEnterNodes.has(nodeId)) {
        attrs.push(`onMouseEnter={() => runLogicTrigger("hover-enter", ${JSON.stringify(nodeId)})}`);
      }
      if (targets.hoverLeaveNodes.has(nodeId)) {
        attrs.push(`onMouseLeave={() => runLogicTrigger("hover-leave", ${JSON.stringify(nodeId)})}`);
      }
      if (targets.inputChangeNodes.has(nodeId)) {
        attrs.push(
          `onChange={(ev) => runLogicTrigger("input-change", ${JSON.stringify(nodeId)}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" })}`,
        );
      }
      if (targets.inputFocusNodes.has(nodeId)) {
        attrs.push(
          `onFocus={(ev) => runLogicTrigger("input-focus", ${JSON.stringify(nodeId)}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" })}`,
        );
      }
      if (targets.inputBlurNodes.has(nodeId)) {
        attrs.push(
          `onBlur={(ev) => runLogicTrigger("input-blur", ${JSON.stringify(nodeId)}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" })}`,
        );
      }
      if (targets.inputSubmitNodes.has(nodeId)) {
        attrs.push(
          `onSubmit={(ev) => { ev.preventDefault(); runLogicTrigger("input-submit", ${JSON.stringify(nodeId)}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" }); }}`,
        );
      }
      if (targets.keyDownNodes.has(nodeId) || targets.keyUpNodes.has(nodeId)) {
        attrs.push('tabIndex={0}');
      }
      if (targets.keyDownNodes.has(nodeId)) {
        attrs.push(
          `onKeyDown={(ev) => runLogicTrigger("key-down", ${JSON.stringify(nodeId)}, { key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey })}`,
        );
      }
      if (targets.keyUpNodes.has(nodeId)) {
        attrs.push(
          `onKeyUp={(ev) => runLogicTrigger("key-up", ${JSON.stringify(nodeId)}, { key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey })}`,
        );
      }
      if (targets.elementScrollTargets.has(nodeId)) {
        attrs.push(
          `onScroll={(ev) => runLogicTrigger("element-scroll", ${JSON.stringify(nodeId)}, { scrollTop: ev.currentTarget.scrollTop ?? 0, scrollLeft: ev.currentTarget.scrollLeft ?? 0 })}`,
        );
      }
      if (targets.dragStartNodes.has(nodeId)) {
        attrs.push(
          `onPointerDown={(ev) => runLogicTrigger("drag-start", ${JSON.stringify(nodeId)}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 })}`,
        );
      }
      if (targets.dragMoveNodes.has(nodeId)) {
        attrs.push(
          `onPointerMove={(ev) => runLogicTrigger("drag-move", ${JSON.stringify(nodeId)}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 })}`,
        );
      }
      if (targets.dragDropNodes.has(nodeId)) {
        attrs.push(
          `onPointerUp={(ev) => runLogicTrigger("drag-drop", ${JSON.stringify(nodeId)}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 })}`,
        );
      }
      return attrs;
    },
    hasDynamicOverride: (nodeId: string) =>
      targets.visibleTargets.has(nodeId)
      || targets.textTargets.has(nodeId)
      || targets.fillTargets.has(nodeId)
      || targets.opacityTargets.has(nodeId)
      || targets.transformTargets.has(nodeId)
      || targets.imageTargets.has(nodeId)
      || targets.disabledTargets.has(nodeId)
      || targets.transitionTargets.has(nodeId)
      || targets.variantTargets.has(nodeId),
    hasDynamicVisible: (nodeId: string) => targets.visibleTargets.has(nodeId),
    hasDynamicText: (nodeId: string) => targets.textTargets.has(nodeId),
    hasDynamicFill: (nodeId: string) => targets.fillTargets.has(nodeId),
    hasDynamicOpacity: (nodeId: string) => targets.opacityTargets.has(nodeId),
    hasDynamicTransform: (nodeId: string) => targets.transformTargets.has(nodeId),
    hasDynamicImage: (nodeId: string) => targets.imageTargets.has(nodeId),
    hasDynamicDisabled: (nodeId: string) => targets.disabledTargets.has(nodeId),
    hasDynamicTransition: (nodeId: string) => targets.transitionTargets.has(nodeId),
    hasDynamicVariant: (nodeId: string, axisId?: string) => {
      const axes = targets.variantTargets.get(nodeId);
      if (!axes) return false;
      return axisId ? axes.has(axisId) : axes.size > 0;
    },
    hasScopedChildLogic: (instanceIdPrefix: string) => {
      const prefix = `${instanceIdPrefix}__`;
      const sets: ReadonlyArray<ReadonlySet<string>> = [
        targets.clickNodes,
        targets.doubleClickNodes,
        targets.clickOutsideNodes,
        targets.hoverEnterNodes,
        targets.hoverLeaveNodes,
        targets.inputChangeNodes,
        targets.inputFocusNodes,
        targets.inputBlurNodes,
        targets.inputSubmitNodes,
        targets.dragStartNodes,
        targets.dragMoveNodes,
        targets.dragDropNodes,
        targets.keyDownNodes,
        targets.keyUpNodes,
        targets.elementScrollTargets,
        targets.scrollViewTargets,
        targets.visibleTargets,
        targets.textTargets,
        targets.fillTargets,
        targets.opacityTargets,
        targets.transformTargets,
        targets.imageTargets,
        targets.disabledTargets,
        targets.transitionTargets,
      ];
      for (const set of sets) {
        for (const id of set) {
          if (id.startsWith(prefix)) return true;
        }
      }
      for (const id of targets.variantTargets.keys()) {
        if (id.startsWith(prefix)) return true;
      }
      return false;
    },
    hasClickInteraction: (nodeId: string) => targets.clickNodes.has(nodeId),
    hasDoubleClickInteraction: (nodeId: string) => targets.doubleClickNodes.has(nodeId),
  };
}
