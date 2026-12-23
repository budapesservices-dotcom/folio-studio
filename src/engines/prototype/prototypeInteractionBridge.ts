import type {
  ComponentDefinition,
  FolioDocument,
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeTransitionEdge,
} from '../../core/document/types';
import type { CanvasPrototypeEvent } from '../canvas/canvasTypes';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../canvas/animationFrameBridge';
import type { PrototypeNodeOverride } from './overrideResolution';
import type { PrototypeScopeRuntimeMemory } from '../../app/workspace/prototypeScopeRuntimeMemory';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../canvas/animationFrameBridge';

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
) => void;

export interface PrototypeScopeTransitionRunnerOptions {
  currentStateByScopeRef: { current: Map<string, string> };
  animationFrameIdsByScopeRef: { current: Map<string, number> };
  getMode: (scopeId: string) => PrototypeScopeRuntimeMemory['mode'] | undefined;
  commitPreviewState: (scopeId: string, stateId: string) => void;
  cancelScopeAnimation: (scopeId: string, workspace: 'main' | 'component', document: FolioDocument) => void;
  setScopeAnimationVisibilityOverrides: (
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => void;
  recordDebug?: (entry: Readonly<Record<string, unknown>>) => void;
}

/** Runs the visual transition only after Interact Mode has loaded this lazy bridge. */
export function runPrototypeScopeTransition(
  scopeId: string,
  scope: PrototypeScopeAST,
  document: FolioDocument | null,
  workspace: 'main' | 'component',
  ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
  fromStateId: string,
  toStateId: string,
  transition: PrototypeTransitionEdge,
  runtime: PrototypeScopeEventRuntime,
  options: PrototypeScopeTransitionRunnerOptions,
): void {
  options.currentStateByScopeRef.current.set(scopeId, toStateId);
  if (!document || options.getMode(scopeId) === 'edit') {
    options.recordDebug?.({
      stage: 'transition-committed-without-animation', scopeId,
      hasDocument: Boolean(document), currentMode: options.getMode(scopeId) ?? null,
      fromStateId, toStateId,
    });
    options.commitPreviewState(scopeId, toStateId);
    return;
  }
  options.cancelScopeAnimation(scopeId, workspace, document);
  const fromState = scope.states[fromStateId];
  const toState = scope.states[toStateId];
  if (!fromState || !toState) return;

  const tracks = runtime.createPrototypeScopeAnimationTracks(document, fromState, toState);
  const reducedMotion = typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const durationMs = reducedMotion ? 0 : Math.max(0, Math.min(60000, transition.motion.durationMs));
  if (!tracks.length || durationMs <= 0 || typeof requestAnimationFrame !== 'function') {
    options.recordDebug?.({
      stage: 'transition-has-no-animation-tracks', scopeId, fromStateId, toStateId,
      trackCount: tracks.length, durationMs,
      hasRequestAnimationFrame: typeof requestAnimationFrame === 'function',
    });
    options.commitPreviewState(scopeId, toStateId);
    return;
  }

  const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, document.id);
  const targetStateOverrides = Object.fromEntries(Object.entries(toState.propertyOverrides).map(([nodeId, properties]) => [
    nodeId, properties as PrototypeNodeOverride,
  ]));
  const targetVisibilityOverrides = Object.fromEntries(Object.entries(targetStateOverrides)
    .filter(([, override]) => override.visible === true)
    .map(([nodeId]) => [nodeId, { visible: true } satisfies PrototypeNodeOverride]));
  options.setScopeAnimationVisibilityOverrides(scopeId, targetVisibilityOverrides);
  options.recordDebug?.({
    stage: 'target-visibility-mounted-for-animation', scopeId, fromStateId, toStateId,
    targetVisibleNodeIds: Object.keys(targetVisibilityOverrides),
  });
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const tick = (now: number) => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      options.commitPreviewState(scopeId, toStateId);
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
      options.animationFrameIdsByScopeRef.current.delete(scopeId);
      publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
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
    const frameOverrides: Record<string, PrototypeNodeOverride> = {};
    for (const [nodeId, patch] of Object.entries(ambientOverrides)) frameOverrides[nodeId] = { ...patch };
    for (const [nodeId, patch] of Object.entries(targetStateOverrides)) {
      frameOverrides[nodeId] = { ...(frameOverrides[nodeId] ?? {}), ...patch };
    }
    for (const [nodeId, patch] of Object.entries(sampledOverrides)) {
      frameOverrides[nodeId] = { ...(frameOverrides[nodeId] ?? {}), ...patch };
    }
    publishCanvasAnimationFrame(frameScopeKey, 'prototype', { document, rigs: null, nodeOverrides: frameOverrides });

    if (rawProgress >= 1) {
      options.commitPreviewState(scopeId, toStateId);
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
      const releaseId = requestAnimationFrame(() => {
        options.animationFrameIdsByScopeRef.current.delete(scopeId);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
      });
      options.animationFrameIdsByScopeRef.current.set(scopeId, releaseId);
      return;
    }
    options.animationFrameIdsByScopeRef.current.set(scopeId, requestAnimationFrame(tick));
  };

  const firstFrameId = requestAnimationFrame(tick);
  options.animationFrameIdsByScopeRef.current.set(scopeId, firstFrameId);
  options.recordDebug?.({
    stage: 'transition-animation-started', scopeId, documentId: document.id, workspace,
    frameScopeKey, fromStateId, toStateId, trackCount: tracks.length, durationMs, firstFrameId,
  });
}

export interface PrototypeScopeEventDispatchOptions {
  scopeId: string;
  scope?: PrototypeScopeAST;
  document: FolioDocument | null;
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

    const match = runtime.resolvePrototypeScopeTransition(scope, currentStateId, event);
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
  recordDebug?: (entry: Readonly<Record<string, unknown>>) => void;
}

export interface PrototypeTransitionRunnerRequest {
  scopeId: string;
  scope: PrototypeScopeAST;
  document: FolioDocument | null;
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
    scopeId, scope, document, workspace, ambientOverrides, fromStateId, toStateId, transition, runtime,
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
  options.cancelScopeAnimation(scopeId, workspace, document);
  const fromState = scope.states[fromStateId];
  const toState = scope.states[toStateId];
  if (!fromState || !toState) return;
  const tracks = runtime.createPrototypeScopeAnimationTracks(document, fromState, toState);
  const reducedMotion = typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const durationMs = reducedMotion ? 0 : Math.max(0, Math.min(60000, transition.motion.durationMs));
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
    return;
  }

  const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, document.id);
  const targetStateOverrides = options.resolveStateOverrides(scope, toStateId);
  const targetVisibilityOverrides = Object.fromEntries(
    Object.entries(targetStateOverrides)
      .filter(([, override]) => override.visible === true)
      .map(([nodeId]) => [nodeId, { visible: true } satisfies PrototypeNodeOverride]),
  );
  options.setScopeAnimationVisibilityOverrides(scopeId, targetVisibilityOverrides);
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
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
      options.animationFrameIdsByScopeRef.current.delete(scopeId);
      publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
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
    publishCanvasAnimationFrame(frameScopeKey, 'prototype', {
      document,
      rigs: null,
      nodeOverrides: frameOverrides,
    });
    if (rawProgress >= 1) {
      options.commitPreviewState(scopeId, toStateId);
      options.setScopeAnimationVisibilityOverrides(scopeId, null);
      const releaseId = requestAnimationFrame(() => {
        options.animationFrameIdsByScopeRef.current.delete(scopeId);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
      });
      options.animationFrameIdsByScopeRef.current.set(scopeId, releaseId);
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
