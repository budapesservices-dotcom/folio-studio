import type {
  ComponentDefinition,
  FolioDocument,
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeTransitionEdge,
} from '../../core/document/types';
import type { CanvasPrototypeEvent } from '../canvas/canvasTypes';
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
