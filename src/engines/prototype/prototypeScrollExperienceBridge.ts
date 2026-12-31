import type {
  ComponentDefinition,
  FolioDocument,
  PrototypeAction,
  PrototypeScopeAST,
} from '../../core/document/types';
import {
  resolvePrototypeScrollTransition,
} from './scopeEventEvaluator';
import type { PrototypeScopeActionMatch } from './scopeEventEvaluator';
import type { PrototypeNodeOverride } from './overrideResolution';
import type { PrototypeScopeEventRuntime } from './prototypeInteractionBridge';

export interface PrototypeScrollProgressDetail {
  sectionId?: string | null;
  progress?: number;
  componentId?: string | null;
  instanceId?: string | null;
}

export interface PrototypeScrollScopeCandidate {
  scopeId: string;
  scope: PrototypeScopeAST;
  instanceId: string | null;
  instanceScoped: boolean;
  componentId?: string;
}

export interface PrototypeScrollExperienceBridgeOptions {
  pageScopeId: string;
  activePageScope?: PrototypeScopeAST;
  components: readonly ComponentDefinition[];
  pageDocument?: FolioDocument | null;
  pageAmbientOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  getPageState: (scopeId: string, scope: PrototypeScopeAST) => string;
  componentInstanceStateByPageScopeRef?: { current: Map<string, Map<string, string>> };
  setComponentInstanceOverridesByPageScope?: (
    updater: (current: Record<string, Readonly<Record<string, PrototypeNodeOverride>>>) =>
      Record<string, Readonly<Record<string, PrototypeNodeOverride>>>,
  ) => void;
  loadRuntime?: () => Promise<PrototypeScopeEventRuntime>;
  runScopeTransition?: (
    scopeId: string,
    scope: PrototypeScopeAST,
    document: FolioDocument | null,
    workspace: 'main' | 'component',
    ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
    fromStateId: string,
    toStateId: string,
    transition: import('../../core/document/types').PrototypeTransitionEdge,
    runtime: PrototypeScopeEventRuntime,
  ) => void;
  setOverlayVisibility?: (scopeId: string, nodeId: string, visible: boolean) => void;
  closeOverlayVisibility?: (scopeId: string, nodeId?: string) => void;
  onPrototypeAction?: (action: PrototypeAction, scopeId: string) => void;
  onStateAction?: (
    candidate: PrototypeScrollScopeCandidate,
    match: PrototypeScopeActionMatch,
    targetStateId: string,
    targetInstanceId: string | null,
  ) => void;
  onSideEffect?: (
    candidate: PrototypeScrollScopeCandidate,
    match: PrototypeScopeActionMatch,
    action: PrototypeAction,
  ) => void;
  /** Progress events captured while this lazy bridge was loading. */
  initialProgressEvents?: readonly unknown[];
}

function resolveInstanceOverrides(
  scope: PrototypeScopeAST,
  stateId: string,
  instanceId: string,
): Record<string, PrototypeNodeOverride> {
  const state = scope.states[stateId];
  if (!state) return {};
  const prefix = `${instanceId}__`;
  return Object.fromEntries(Object.entries(state.propertyOverrides).map(([nodeId, properties]) => [
    `${prefix}${nodeId}`,
    properties as PrototypeNodeOverride,
  ]));
}

function readProgressDetail(value: unknown): PrototypeScrollProgressDetail | null {
  const candidate = value && typeof value === 'object' && 'detail' in value
    ? (value as { detail?: unknown }).detail
    : value;
  if (!candidate || typeof candidate !== 'object') return null;
  const detail = candidate as Record<string, unknown>;
  if (typeof detail.sectionId !== 'string' ||
      typeof detail.progress !== 'number' || !Number.isFinite(detail.progress) ||
      detail.progress < 0 || detail.progress > 1 ||
      (detail.componentId !== undefined && detail.componentId !== null && typeof detail.componentId !== 'string') ||
      (detail.instanceId !== undefined && detail.instanceId !== null && typeof detail.instanceId !== 'string')) return null;
  return detail as unknown as PrototypeScrollProgressDetail;
}

/**
 * Bridges the existing Scroll Experience Engine progress event into Prototype
 * scopes. This module is imported only while Main Canvas Interact Mode is active;
 * it never installs another observer or scroll timeline.
 */
export function attachPrototypeScrollExperienceBridge(
  options: PrototypeScrollExperienceBridgeOptions,
): () => void {
  const activeEdgesByScopeInstance = new Map<string, Map<string, boolean>>();
  let disposed = false;

  const handleProgressDetail = (detail: PrototypeScrollProgressDetail | null) => {
    if (!detail || disposed) return;

    const candidates: PrototypeScrollScopeCandidate[] = [];
    if (detail.componentId && detail.instanceId) {
      const component = options.components.find((item) => item.id === detail.componentId);
      if (component?.prototypeScope) {
        candidates.push({
          scopeId: `component:${component.id}`,
          scope: component.prototypeScope,
          instanceId: detail.instanceId,
          instanceScoped: true,
          componentId: component.id,
        });
      }
    }
    if (options.activePageScope) {
      candidates.push({
        scopeId: options.pageScopeId,
        scope: options.activePageScope,
        instanceId: detail.instanceId ?? null,
        instanceScoped: false,
      });
    }

    for (const candidate of candidates) {
      const matchingEdges = Object.values(candidate.scope.transitions).filter((edge) =>
        edge.trigger.type === 'scrollTrigger' &&
        (edge.trigger.targetInstanceId === undefined ||
          edge.trigger.targetInstanceId === candidate.instanceId ||
          (candidate.instanceId !== null &&
            candidate.instanceId.endsWith(`__${edge.trigger.targetInstanceId}`))) &&
        (edge.trigger.sectionId === detail.sectionId ||
          (candidate.instanceId !== null &&
            detail.sectionId === `${candidate.instanceId}__${edge.trigger.sectionId}`)),
      );
      if (matchingEdges.length === 0) continue;

      const activationKey = `${candidate.scopeId}:${candidate.instanceId ?? '__page__'}`;
      let activeEdges = activeEdgesByScopeInstance.get(activationKey);
      if (!activeEdges) {
        activeEdges = new Map<string, boolean>();
        activeEdgesByScopeInstance.set(activationKey, activeEdges);
      }

      const currentStateId = candidate.instanceScoped && candidate.instanceId
        ? options.componentInstanceStateByPageScopeRef?.current.get(options.pageScopeId)?.get(candidate.instanceId)
          ?? candidate.scope.initialStateId
        : options.getPageState(candidate.scopeId, candidate.scope);
      for (const edge of matchingEdges) {
        if (edge.trigger.type !== 'scrollTrigger') continue;
        const wasActive = activeEdges.get(edge.id) === true;
        const isActive = detail.progress! >= edge.trigger.start && detail.progress! <= edge.trigger.end;
        activeEdges.set(edge.id, isActive);
        if (!isActive || wasActive || edge.sourceStateId !== currentStateId) continue;

        const match = resolvePrototypeScrollTransition(
          candidate.scope,
          currentStateId,
          detail.sectionId!,
          detail.progress!,
          candidate.instanceId,
        );
        if (!match || match.transition.id !== edge.id) continue;

        const action = match.transition.action;
        if (action.type === 'setState' || action.type === 'toggleState') {
          const targetStateId = action.type === 'setState'
            ? action.targetStateId
            : currentStateId === action.stateAId ? action.stateBId
              : currentStateId === action.stateBId ? action.stateAId : '';
          if (!targetStateId || !candidate.scope.states[targetStateId]) continue;
          const targetInstanceId = action.type === 'setState'
            ? (action.targetInstanceId ?? (candidate.instanceScoped ? candidate.instanceId : null))
            : (candidate.instanceScoped ? candidate.instanceId : null);
          if (options.onStateAction) {
            options.onStateAction(candidate, match, targetStateId, targetInstanceId);
          } else if (targetInstanceId && options.setComponentInstanceOverridesByPageScope &&
              options.componentInstanceStateByPageScopeRef) {
            const nextOverrides = resolveInstanceOverrides(candidate.scope, targetStateId, targetInstanceId);
            options.setComponentInstanceOverridesByPageScope((current) => {
              const merged = { ...(current[options.pageScopeId] ?? {}) };
              const prefix = `${targetInstanceId}__`;
              for (const nodeId of Object.keys(merged)) if (nodeId.startsWith(prefix)) delete merged[nodeId];
              Object.assign(merged, nextOverrides);
              return { ...current, [options.pageScopeId]: merged };
            });
            const states = options.componentInstanceStateByPageScopeRef.current.get(options.pageScopeId) ?? new Map<string, string>();
            states.set(targetInstanceId, targetStateId);
            options.componentInstanceStateByPageScopeRef.current.set(options.pageScopeId, states);
          } else if (!targetInstanceId && options.loadRuntime && options.runScopeTransition) {
            void options.loadRuntime().then((runtime) => {
              if (disposed) return;
              options.runScopeTransition!(
                candidate.scopeId, candidate.scope, options.pageDocument ?? null, 'main',
                options.pageAmbientOverrides ?? {}, match.fromStateId, targetStateId, match.transition, runtime,
              );
            }).catch(() => {
              // Runtime loading failures must not mutate the active Prototype state.
            });
          }
          continue;
        }
        if (options.onSideEffect) {
          options.onSideEffect(candidate, match, action);
          continue;
        }
        if (action.type === 'openOverlay') {
          const component = candidate.instanceScoped && candidate.componentId
            ? options.components.find((item) => item.id === candidate.componentId)
            : undefined;
          const overlayNode = component
            ? component.document.nodes.find((node) => node.id === action.overlayNodeId)
            : options.pageDocument?.nodes.find((node) => node.id === action.overlayNodeId);
          const overlayId = component && candidate.instanceId
            ? `${candidate.instanceId}__${action.overlayNodeId}`
            : action.overlayNodeId;
          if (overlayNode?.overlay) options.setOverlayVisibility?.(options.pageScopeId, overlayId, true);
          continue;
        }
        if (action.type === 'closeOverlay') {
          const overlayId = candidate.instanceScoped && candidate.instanceId && action.overlayNodeId
            ? `${candidate.instanceId}__${action.overlayNodeId}`
            : action.overlayNodeId;
          options.closeOverlayVisibility?.(options.pageScopeId, overlayId);
          continue;
        }
        const resolvedAction = candidate.instanceScoped && candidate.instanceId && action.type === 'scrollToSection'
          ? { ...action, sectionId: `${candidate.instanceId}__${action.sectionId}` }
          : action;
        options.onPrototypeAction?.(resolvedAction, candidate.scopeId);
      }
    }
  };

  const handleScrollProgress = (event: Event) => {
    handleProgressDetail(readProgressDetail(event));
  };
  const handlePreviewMessage = (event: MessageEvent<unknown>) => {
    if (!event.data || typeof event.data !== 'object') return;
    const message = event.data as { type?: unknown; detail?: unknown };
    if (message.type !== 'folio-scroll-progress') return;
    if (event.origin !== 'null' && event.origin !== window.location.origin) return;
    const sourceIsOwnedFrame = typeof document.querySelectorAll === 'function' &&
      Array.from(document.querySelectorAll('iframe')).some((frame) => frame.contentWindow === event.source);
    if (!sourceIsOwnedFrame) return;
    handleProgressDetail(readProgressDetail(message.detail));
  };

  document.addEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
  if (typeof window !== 'undefined') window.addEventListener('message', handlePreviewMessage);

  // Replay valid progress snapshots captured by the workspace while this lazy
  // module was loading. This closes the event-loss window on first Interact.
  for (const pendingEvent of options.initialProgressEvents ?? []) {
    handleProgressDetail(readProgressDetail(pendingEvent));
  }

  return () => {
    disposed = true;
    document.removeEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
    if (typeof window !== 'undefined') window.removeEventListener('message', handlePreviewMessage);
    activeEdgesByScopeInstance.clear();
  };
}
