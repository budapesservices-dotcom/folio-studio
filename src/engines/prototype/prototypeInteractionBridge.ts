import type {
  ComponentDefinition,
  FolioDocument,
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeTransitionEdge,
} from '../../core/document/types';
import type { CanvasPrototypeEvent } from '../canvas/canvasTypes';
import {
  getCanvasAnimationFrameScopeKey,
  publishCanvasAnimationFrame,
  publishCanvasAnimationFrameForInstance,
} from '../canvas/animationFrameBridge';
import type { PrototypeNodeOverride } from './overrideResolution';
import type { PrototypeScopeRuntimeMemory } from '../../app/workspace/prototypeScopeRuntimeMemory';

export type ReversibleModifierKind = 'hover' | 'focus' | 'pressed';

export interface ReversibleHoverOrigin {
  readonly kind: ReversibleModifierKind;
  readonly fromStateId: string;
  readonly toStateId: string;
  readonly transition: PrototypeTransitionEdge;
}

export interface PrototypeScopeEventRuntime {
  evaluateLayerTransitionProgress: typeof import('./layerTransition').evaluateLayerTransitionProgress;
  createPrototypeScopeAnimationTracks: typeof import('./scopeTransitionAnimation').createPrototypeScopeAnimationTracks;
  samplePrototypeScopeAnimationTracks: typeof import('./scopeTransitionAnimation').samplePrototypeScopeAnimationTracks;
  resolvePrototypeScopeTransition: typeof import('./scopeEventEvaluator').resolvePrototypeScopeTransition;
  resolvePrototypeActiveTargetBinding?: typeof import('./scopeEventEvaluator').resolvePrototypeActiveTargetBinding;
  resolvePrototypeScopeAction: typeof import('./scopeEventEvaluator').resolvePrototypeScopeAction;
  resolvePrototypeScrollTransition: typeof import('./scopeEventEvaluator').resolvePrototypeScrollTransition;
}

type TransitionRunner = (
  scopeId: string,
  scope: PrototypeScopeAST,
  document: FolioDocument | null,
  workspace: 'main' | 'component',
  ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
  fromStateId: string,
  toStateId: string,
  transition: PrototypeTransitionEdge,
  runtime: PrototypeScopeEventRuntime,
  instancePath?: string,
  frameDocument?: FolioDocument,
  activeTargetNodeId?: string,
) => void;

export type PrototypeTransientNodeOverridesByScope = Record<
  string,
  Readonly<Record<string, PrototypeNodeOverride>>
>;
export type SetPrototypeTransientNodeOverridesByScope = (
  updater: (current: PrototypeTransientNodeOverridesByScope) => PrototypeTransientNodeOverridesByScope,
) => void;

export function createPrototypeOverlayVisibilityHandlers(
  setOverrides: SetPrototypeTransientNodeOverridesByScope,
) {
  return {
    setOverlayVisibility: (scopeId: string, nodeId: string, visible: boolean) =>
      setOverrides((current) => ({
        ...current,
        [scopeId]: { ...(current[scopeId] ?? {}), [nodeId]: { ...(current[scopeId]?.[nodeId] ?? {}), visible } },
      })),
    closeOverlayVisibility: (scopeId: string, nodeId?: string) => setOverrides((current) => {
      const existing = current[scopeId];
      if (!existing) return current;
      const next = { ...current };
      if (!nodeId) delete next[scopeId];
      else {
        const scoped = { ...existing };
        delete scoped[nodeId];
        if (Object.keys(scoped).length) next[scopeId] = scoped;
        else delete next[scopeId];
      }
      return next;
    }),
  };
}

export interface PrototypeScopeModeUpdateOptions {
  scopeId: string;
  mode: 'edit' | 'interact';
  scope?: PrototypeScopeAST;
  document: FolioDocument | null;
  workspace: 'main' | 'component';
  memory: PrototypeScopeRuntimeMemory;
  currentStateByScopeRef: { current: Map<string, string> };
  resolveNodeOverrides?: (stateId: string) => Readonly<Record<string, PrototypeNodeOverride>>;
  settleScopeAnimation?: (
    scopeId: string,
    workspace: 'main' | 'component',
    document: FolioDocument | null,
    nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
  ) => void;
  updateMemory: (patch: Partial<PrototypeScopeRuntimeMemory>) => void;
  recordDebug?: (entry: Readonly<Record<string, unknown>>) => void;
  pageId?: string;
}

export function applyPrototypeScopeModeUpdate(options: PrototypeScopeModeUpdateOptions): void {
  const {
    scopeId, mode, scope, document, workspace, memory, currentStateByScopeRef,
    resolveNodeOverrides, settleScopeAnimation, updateMemory, recordDebug, pageId,
  } = options;
  if (mode === 'edit' && scope && resolveNodeOverrides && settleScopeAnimation) {
    const selectedPreviewId = memory.editPreviewStateId;
    const runtimeStateId = currentStateByScopeRef.current.get(scopeId);
    const currentStateId = selectedPreviewId && scope.states[selectedPreviewId]
      ? selectedPreviewId
      : runtimeStateId && scope.states[runtimeStateId]
        ? runtimeStateId
        : scope.initialStateId;
    currentStateByScopeRef.current.set(scopeId, currentStateId);
    if (workspace === 'main') recordDebug?.({
      stage: 'page-mode-edit',
      scopeId,
      pageId: pageId ?? null,
      prototypeScopeId: scope.scopeId,
      currentStateId,
      initialStateId: scope.initialStateId,
      hasSelectedState: Boolean(scope.states[currentStateId]),
      selectedStateName: scope.states[currentStateId]?.name ?? null,
      availableStateIds: Object.keys(scope.states),
      memoryBefore: memory,
    });
    settleScopeAnimation(scopeId, workspace, document, resolveNodeOverrides(currentStateId));
    updateMemory({
      mode,
      editPreviewStateId: currentStateId === scope.initialStateId ? null : currentStateId,
    });
    return;
  }
  updateMemory({ mode });
}

export interface PrototypeScopeEventDispatchOptions {
  scopeId: string;
  scope?: PrototypeScopeAST;
  document: FolioDocument | null;
  /** Canvas document receiving frames when document is an embedded Component Master. */
  frameDocument?: FolioDocument;
  workspace: 'main' | 'component';
  ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  event: CanvasPrototypeEvent;
  components: readonly ComponentDefinition[];
  getMemory: (scopeId: string) => PrototypeScopeRuntimeMemory;
  hoverOriginsByScopeRef: { current: Map<string, Map<string, ReversibleHoverOrigin>> };
  loadRuntime: () => Promise<PrototypeScopeEventRuntime>;
  currentStateForScope: (
    scopeId: string,
    scope: PrototypeScopeAST,
    memory: PrototypeScopeRuntimeMemory,
  ) => string;
  runScopeTransition: TransitionRunner;
  setOverlayVisibility: (scopeId: string, nodeId: string, visible: boolean) => void;
  closeOverlayVisibility: (scopeId: string, nodeId?: string) => void;
  onPrototypeAction?: (action: PrototypeAction, scopeId: string) => void;
  recordDebug?: (entry: Readonly<Record<string, unknown>>) => void;
}

export function isDisabledPrototypePath(
  document: FolioDocument | null,
  nodePath: readonly string[],
  components: readonly ComponentDefinition[],
): boolean {
  if (!nodePath.length) return false;
  const pageNodes = new Map((document?.nodes ?? []).map((node) => [node.id, node]));
  if (nodePath.some((nodeId) => pageNodes.get(nodeId)?.disabled === true)) return true;

  // Only inspect the component master referenced by the concrete instance in
  // this event path. Matching every master by suffix would let a disabled
  // "button" in another component block unrelated instances.
  for (const instanceNode of pageNodes.values()) {
    if (instanceNode.type !== 'component-instance') continue;
    const prefix = `${instanceNode.id}__`;
    const projectedIds = nodePath.filter((nodeId) => nodeId.startsWith(prefix));
    if (!projectedIds.length) continue;
    const master = components.find((component) => component.id === instanceNode.componentId);
    if (!master) continue;
    const disabledIds = new Set(master.document.nodes.filter((node) => node.disabled === true).map((node) => node.id));
    if (projectedIds.some((nodeId) => disabledIds.has(nodeId.slice(prefix.length)))) return true;
  }
  return false;
}

/** Resolve events only after the lazy interaction runtime has loaded. */
export function dispatchPrototypeScopeEvent(options: PrototypeScopeEventDispatchOptions): void {
  const {
    scopeId,
    scope,
    document,
    frameDocument,
    workspace,
    ambientOverrides,
    event,
    components,
    getMemory,
    hoverOriginsByScopeRef,
    loadRuntime,
    currentStateForScope,
    runScopeTransition,
    setOverlayVisibility,
    closeOverlayVisibility,
    onPrototypeAction,
    recordDebug,
  } = options;
  const eventMemory = getMemory(scopeId);
  recordDebug?.({
    stage: 'received',
    scopeId,
    hasScope: Boolean(scope),
    hasDocument: Boolean(document),
    documentId: document?.id ?? null,
    memoryMode: eventMemory.mode,
    previewStateId: eventMemory.editPreviewStateId,
    eventType: event.type,
    nodePath: [...event.nodePath],
  });
  if (!scope || eventMemory.mode !== 'interact' ||
      isDisabledPrototypePath(document, event.nodePath, components)) return;

  void loadRuntime().then((runtime) => {
    const memory = getMemory(scopeId);
    // Ignore input queued before the user exits Interact Mode.
    if (memory.mode !== 'interact' ||
        isDisabledPrototypePath(document, event.nodePath, components)) return;
    const currentStateId = currentStateForScope(scopeId, scope, memory);
    const hoverMap = hoverOriginsByScopeRef.current.get(scopeId) ?? new Map<string, ReversibleHoverOrigin>();
    hoverOriginsByScopeRef.current.set(scopeId, hoverMap);

    const releaseKind: ReversibleModifierKind | null =
      event.type === 'pointerLeave' ? 'hover' :
      event.type === 'blur' ? 'focus' :
      event.type === 'pointerUp' ? 'pressed' : null;
    if (releaseKind) {
      for (const nodeId of event.nodePath) {
        const key = `${releaseKind}:${nodeId}`;
        const origin = hoverMap.get(key);
        if (!origin) continue;
        hoverMap.delete(key);
        const activeStateId = currentStateForScope(scopeId, scope, memory);
        if (activeStateId !== origin.toStateId) continue;
        runScopeTransition(
          scopeId,
          scope,
          document,
          workspace,
          ambientOverrides,
          activeStateId,
          origin.fromStateId,
          origin.transition,
          runtime,
          event.instancePath,
          frameDocument,
        );
        break;
      }
      return;
    }

    const actionMatch = runtime.resolvePrototypeScopeAction(scope, currentStateId, event);
    if (actionMatch) {
      const action = actionMatch.transition.action;
      if (action.type === 'openOverlay') {
        const overlayNode = document?.nodes.find((node) => node.id === action.overlayNodeId);
        if (overlayNode?.overlay) setOverlayVisibility(scopeId, action.overlayNodeId, true);
        return;
      }
      if (action.type === 'closeOverlay') {
        closeOverlayVisibility(scopeId, action.overlayNodeId);
        return;
      }
      if (action.type !== 'setState' && action.type !== 'toggleState') {
        onPrototypeAction?.(action, scopeId);
        return;
      }
    }


    // Explicit transitions (especially sourceNodeId-specific edges) win. A declarative
    // item binding is the scope-wide fallback, not a way to bypass manual edge controls.
    const match = runtime.resolvePrototypeScopeTransition(scope, currentStateId, event);
    if (!match) {
      const bindingMatch = runtime.resolvePrototypeActiveTargetBinding?.(scope, currentStateId, event) ?? null;
      if (bindingMatch) {
        let stableFromStateId = bindingMatch.fromStateId;
        // A click/focus selection supersedes an active reversible hover modifier.
        if (bindingMatch.trigger === 'click' || bindingMatch.trigger === 'focus') {
          for (const [key, origin] of hoverMap) {
            if ((origin.kind !== 'hover' && origin.kind !== 'focus') || origin.toStateId !== currentStateId) continue;
            stableFromStateId = origin.fromStateId;
            hoverMap.delete(key);
            break;
          }
        }
        const motion = scope.followActiveTarget?.motion ?? { easing: 'ease-out', durationMs: 180 };
        const bindingTransition: PrototypeTransitionEdge = {
          id: 'active-target-binding:' + bindingMatch.binding.itemNodeId + ':' + bindingMatch.toStateId,
          sourceStateId: stableFromStateId,
          sourceNodeId: bindingMatch.binding.itemNodeId,
          targetStateId: bindingMatch.toStateId,
          trigger: bindingMatch.trigger === 'hover'
            ? { type: 'hover', reversible: true }
            : bindingMatch.trigger === 'focus'
              ? { type: 'focus', reversible: true }
              : { type: 'click' },
          action: { type: 'setState', targetStateId: bindingMatch.toStateId },
          motion,
        };
        if (bindingMatch.trigger === 'hover' || bindingMatch.trigger === 'focus') {
          const kind = bindingMatch.trigger;
          hoverMap.set(kind + ':' + bindingMatch.binding.itemNodeId, {
            kind,
            fromStateId: stableFromStateId,
            toStateId: bindingMatch.toStateId,
            transition: bindingTransition,
          });
        }
        runScopeTransition(
          scopeId,
          scope,
          document,
          workspace,
          ambientOverrides,
          stableFromStateId,
          bindingMatch.toStateId,
          bindingTransition,
          runtime,
          event.instancePath,
          frameDocument,
          bindingMatch.binding.itemNodeId,
        );
        return;
      }
  
    }
    recordDebug?.({
      stage: 'resolved',
      scopeId,
      memoryMode: memory.mode,
      currentStateId,
      stateIds: Object.keys(scope.states),
      transitions: Object.values(scope.transitions).map((edge) => ({
        id: edge.id,
        sourceStateId: edge.sourceStateId,
        sourceNodeId: edge.sourceNodeId ?? null,
        trigger: edge.trigger.type,
        action: edge.action,
      })),
      eventType: event.type,
      nodePath: [...event.nodePath],
      match: match ? {
        transitionId: match.transition.id,
        fromStateId: match.fromStateId,
        toStateId: match.toStateId,
      } : null,
    });
    if (!match) return;

    const modifierKind: ReversibleModifierKind | null =
      event.type === 'pointerEnter' && match.transition.trigger.type === 'hover' ? 'hover' :
      event.type === 'focus' && match.transition.trigger.type === 'focus' ? 'focus' :
      event.type === 'pointerDown' && match.transition.trigger.type === 'pointerDown' ? 'pressed' :
      null;
    if (modifierKind && 'reversible' in match.transition.trigger && match.transition.trigger.reversible) {
      const nodeId = match.transition.sourceNodeId ?? event.nodePath[0] ?? '__scope__';
      hoverMap.set(`${modifierKind}:${nodeId}`, {
        kind: modifierKind,
        fromStateId: match.fromStateId,
        toStateId: match.toStateId,
        transition: match.transition,
      });
    }

    runScopeTransition(
      scopeId,
      scope,
      document,
      workspace,
      ambientOverrides,
      match.fromStateId,
      match.toStateId,
      match.transition,
      runtime,
      event.instancePath,
      frameDocument,
    );
  }).catch((error: unknown) => {
    recordDebug?.({
      stage: 'runtime-error',
      scopeId,
      eventType: event.type,
      error: error instanceof Error ? error.message : String(error),
    });
    console.error('FOLIO could not load the Prototype interaction runtime:', error);
  });
}


export interface PrototypeTransitionRunnerOptions {
  currentStateByScopeRef: { current: Map<string, string> };
  animationFrameIdsByScopeRef: { current: Map<string, number> };
  getMemory: (scopeId: string) => PrototypeScopeRuntimeMemory;
  resolveStateOverrides: (
    scope: PrototypeScopeAST,
    stateId: string,
  ) => Readonly<Record<string, PrototypeNodeOverride>>;
  mergeNodeOverrides: (
    ...sources: Array<Readonly<Record<string, PrototypeNodeOverride>> | undefined>
  ) => Record<string, PrototypeNodeOverride>;
  cancelScopeAnimation: (
    scopeId: string,
    workspace: 'main' | 'component',
    document: FolioDocument | null,
  ) => void;
  commitPreviewState: (scopeId: string, stateId: string) => void;
  setScopeAnimationVisibilityOverrides: (
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => void;
  setScopeRuntimeStateOverrides?: (
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => void;
  recordDebug?: (entry: Readonly<Record<string, unknown>>) => void;
}

export interface PrototypeTransitionRunnerRequest {
  scopeId: string;
  scope: PrototypeScopeAST;
  document: FolioDocument | null;
  /** Canvas document to patch for an embedded instance transition. */
  frameDocument?: FolioDocument;
  /** Concrete Component Instance path; overrides are projected with this prefix. */
  instancePath?: string;
  workspace: 'main' | 'component';
  ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  fromStateId: string;
  toStateId: string;
  transition: PrototypeTransitionEdge;
  runtime: PrototypeScopeEventRuntime;
}

/** Optional tween orchestration is kept in the same lazy module as interaction arbitration. */
export function runPrototypeScopeTransition(
  options: PrototypeTransitionRunnerOptions,
  request: PrototypeTransitionRunnerRequest,
): void {
  const {
    scopeId, scope, document, frameDocument, instancePath, workspace,
    ambientOverrides, fromStateId, toStateId, transition, runtime,
  } = request;
  options.currentStateByScopeRef.current.set(scopeId, toStateId);
  const memory = options.getMemory(scopeId);
  if (!document || memory.mode === 'edit') {
    options.recordDebug?.({
      stage: 'transition-committed-without-animation',
      scopeId,
      hasDocument: Boolean(document),
      currentMode: memory.mode,
      fromStateId,
      toStateId,
    });
    options.commitPreviewState(scopeId, toStateId);
    return;
  }
  const embeddedInstance = Boolean(instancePath && frameDocument);
  if (embeddedInstance) {
    const previousFrameId = options.animationFrameIdsByScopeRef.current.get(scopeId);
    if (previousFrameId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(previousFrameId);
      options.animationFrameIdsByScopeRef.current.delete(scopeId);
    }
  } else {
    options.cancelScopeAnimation(scopeId, workspace, document);
  }
  const fromState = scope.states[fromStateId];
  const toState = scope.states[toStateId];
  if (!fromState || !toState) return;
  const tracks = runtime.createPrototypeScopeAnimationTracks(document, fromState, toState);
  const reducedMotion = typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const durationMs = reducedMotion ? 0 : Math.max(0, Math.min(60000, transition.motion.durationMs));
  const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, frameDocument?.id ?? document.id);
  const targetStateOverrides = options.resolveStateOverrides(scope, toStateId);
  const finalNodeOverrides = options.mergeNodeOverrides(ambientOverrides, targetStateOverrides);
  const projectOverrides = (overrides: Readonly<Record<string, PrototypeNodeOverride>>) => {
    if (!embeddedInstance || !instancePath) return { ...overrides };
    return Object.fromEntries(Object.entries(overrides).map(([nodeId, patch]) => [
      `${instancePath}__${nodeId}`,
      patch,
    ]));
  };
  const publishOverrides = (overrides: Readonly<Record<string, PrototypeNodeOverride>>) => {
    if (embeddedInstance && instancePath && frameDocument) {
      publishCanvasAnimationFrameForInstance(frameScopeKey, instancePath, {
        document: frameDocument,
        rigs: null,
        nodeOverrides: projectOverrides(overrides),
      });
      return;
    }
    publishCanvasAnimationFrame(frameScopeKey, 'prototype', {
      document,
      rigs: null,
      nodeOverrides: { ...overrides },
    });
  };
  const scheduleAnimationFrameRelease = () => {
    if (embeddedInstance) return;
    const firstReleaseId = requestAnimationFrame(() => {
      if (options.animationFrameIdsByScopeRef.current.get(scopeId) !== firstReleaseId) return;
      const secondReleaseId = requestAnimationFrame(() => {
        if (options.animationFrameIdsByScopeRef.current.get(scopeId) !== secondReleaseId) return;
        options.animationFrameIdsByScopeRef.current.delete(scopeId);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
      });
      options.animationFrameIdsByScopeRef.current.set(scopeId, secondReleaseId);
    });
    options.animationFrameIdsByScopeRef.current.set(scopeId, firstReleaseId);
  };
  const publishFinalRuntimeState = () => {
    if (!embeddedInstance) {
      options.setScopeRuntimeStateOverrides?.(scopeId, targetStateOverrides);
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
    }
    publishOverrides(finalNodeOverrides);
    scheduleAnimationFrameRelease();
  };
  if (!tracks.length || durationMs <= 0 || typeof requestAnimationFrame !== 'function') {
    options.recordDebug?.({
      stage: 'transition-has-no-animation-tracks',
      scopeId,
      fromStateId,
      toStateId,
      trackCount: tracks.length,
      durationMs,
      hasRequestAnimationFrame: typeof requestAnimationFrame === 'function',
    });
    options.commitPreviewState(scopeId, toStateId);
    if (!embeddedInstance) {
      options.setScopeRuntimeStateOverrides?.(scopeId, targetStateOverrides);
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
    } else {
      publishOverrides(finalNodeOverrides);
    }
    options.recordDebug?.({
      stage: 'runtime-state-overrides-committed',
      scopeId,
      fromStateId,
      toStateId,
      nodeOverrideIds: Object.keys(finalNodeOverrides),
    });
    return;
  }

  const targetVisibilityOverrides = Object.fromEntries(
    Object.entries(targetStateOverrides)
      .filter(([, override]) => override.visible === true)
      .map(([nodeId]) => [nodeId, { visible: true } satisfies PrototypeNodeOverride]),
  );
  if (!embeddedInstance) options.setScopeAnimationVisibilityOverrides(scopeId, targetVisibilityOverrides);
  options.recordDebug?.({
    stage: 'target-visibility-mounted-for-animation',
    scopeId,
    fromStateId,
    toStateId,
    targetVisibleNodeIds: Object.keys(targetVisibilityOverrides),
  });
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const tick = (now: number) => {
    const reduceMotionNow = typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotionNow) {
      options.commitPreviewState(scopeId, toStateId);
      options.animationFrameIdsByScopeRef.current.delete(scopeId);
      publishFinalRuntimeState();
      return;
    }
    const rawProgress = Math.max(0, Math.min(1, (now - startedAt) / durationMs));
    const spring = transition.motion.spring
      ? {
          stiffness: transition.motion.spring.stiffness,
          damping: transition.motion.spring.damping,
          mass: transition.motion.spring.mass ?? 1,
        }
      : undefined;
    const easedProgress = runtime.evaluateLayerTransitionProgress(
      rawProgress, transition.motion.easing, spring, durationMs,
    );
    const sampledOverrides = runtime.samplePrototypeScopeAnimationTracks(tracks, easedProgress, rawProgress);
    const frameOverrides = options.mergeNodeOverrides(ambientOverrides, targetStateOverrides);
    for (const [nodeId, override] of Object.entries(sampledOverrides)) {
      frameOverrides[nodeId] = { ...(frameOverrides[nodeId] ?? {}), ...override };
    }
    publishOverrides(frameOverrides);
    if (rawProgress >= 1) {
      options.commitPreviewState(scopeId, toStateId);
      if (!embeddedInstance) {
        options.setScopeAnimationVisibilityOverrides(scopeId, null);
        options.setScopeRuntimeStateOverrides?.(scopeId, targetStateOverrides);
      }
      options.recordDebug?.({
        stage: 'runtime-state-overrides-committed',
        scopeId,
        fromStateId,
        toStateId,
        nodeOverrideIds: Object.keys(frameOverrides),
      });
      scheduleAnimationFrameRelease();
      return;
    }
    const nextFrameId = requestAnimationFrame(tick);
    options.animationFrameIdsByScopeRef.current.set(scopeId, nextFrameId);
  };
  const firstFrameId = requestAnimationFrame(tick);
  options.animationFrameIdsByScopeRef.current.set(scopeId, firstFrameId);
  options.recordDebug?.({
    stage: 'transition-animation-started',
    scopeId,
    documentId: document.id,
    workspace,
    frameScopeKey,
    fromStateId,
    toStateId,
    trackCount: tracks.length,
    durationMs,
    firstFrameId,
  });
}
