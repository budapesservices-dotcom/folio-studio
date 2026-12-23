import type {
  ComponentDefinition,
  PrototypeAction,
  PrototypeScopeAST,
} from '../../core/document/types';
import {
  resolvePrototypeScrollTransition,
} from './scopeEventEvaluator';
import type {
  PrototypeScopeActionMatch,
} from './scopeEventEvaluator';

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
  getCurrentState: (candidate: PrototypeScrollScopeCandidate) => string;
  onStateAction: (
    candidate: PrototypeScrollScopeCandidate,
    match: PrototypeScopeActionMatch,
    targetStateId: string,
    targetInstanceId: string | null,
  ) => void;
  onSideEffect: (
    candidate: PrototypeScrollScopeCandidate,
    match: PrototypeScopeActionMatch,
    action: PrototypeAction,
  ) => void;
}

function readProgressDetail(event: Event): PrototypeScrollProgressDetail | null {
  const detail = (event as CustomEvent<PrototypeScrollProgressDetail>).detail;
  if (!detail || typeof detail.sectionId !== 'string' ||
      !Number.isFinite(detail.progress) || detail.progress === undefined ||
      detail.progress < 0 || detail.progress > 1) return null;
  return detail;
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

  const handleScrollProgress = (event: Event) => {
    const detail = readProgressDetail(event);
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

      const currentStateId = options.getCurrentState(candidate);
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
          options.onStateAction(candidate, match, targetStateId, targetInstanceId);
        } else {
          options.onSideEffect(candidate, match, action);
        }
      }
    }
  };

  document.addEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
  return () => {
    disposed = true;
    document.removeEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
    activeEdgesByScopeInstance.clear();
  };
}
