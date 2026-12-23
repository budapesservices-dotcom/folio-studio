import type {
  PrototypeScopeAST,
  PrototypeTransitionEdge,
} from '../../core/document/types';

export type PrototypeScopeEventType = 'click' | 'doubleClick' | 'pointerEnter' | 'pointerLeave';

export interface PrototypeScopeEvent {
  readonly type: PrototypeScopeEventType;
  /** Deepest target first, followed by its containing nodes. */
  readonly nodePath: readonly string[];
}

export interface PrototypeScopeTransitionMatch {
  readonly transition: PrototypeTransitionEdge;
  readonly fromStateId: string;
  readonly toStateId: string;
}

function triggerForEvent(type: PrototypeScopeEventType): 'click' | 'doubleClick' | 'hover' {
  if (type === 'doubleClick') return 'doubleClick';
  if (type === 'pointerEnter' || type === 'pointerLeave') return 'hover';
  return 'click';
}

function resolveActionTarget(
  transition: PrototypeTransitionEdge,
  currentStateId: string,
): string | null {
  const action = transition.action;
  if (action.type === 'setState') return action.targetStateId;
  if (action.type === 'toggleState') {
    if (currentStateId === action.stateAId) return action.stateBId;
    if (currentStateId === action.stateBId) return action.stateAId;
  }
  return null;
}

/**
 * Selects one deterministic state-changing edge for a delegated Canvas event.
 * Node-scoped edges win over scope-wide edges; the deepest matching node wins.
 * Navigation, overlay and scroll actions remain outside this Phase 1 evaluator.
 */
export function resolvePrototypeScopeTransition(
  scope: PrototypeScopeAST | undefined,
  currentStateId: string,
  event: PrototypeScopeEvent,
): PrototypeScopeTransitionMatch | null {
  if (!scope || !scope.states[currentStateId]) return null;
  if (event.type === 'pointerLeave') return null;

  const triggerType = triggerForEvent(event.type);
  const nodePath = [...new Set(event.nodePath.filter((id) => typeof id === 'string' && id.length > 0))];
  const candidates = Object.values(scope.transitions)
    .filter((edge) => edge.sourceStateId === currentStateId && edge.trigger.type === triggerType)
    .map((transition) => ({
      transition,
      depth: transition.sourceNodeId === undefined
        ? Number.POSITIVE_INFINITY
        : nodePath.indexOf(transition.sourceNodeId),
    }))
    .filter((entry) => entry.transition.sourceNodeId === undefined || entry.depth >= 0)
    .sort((a, b) =>
      a.depth - b.depth ||
      a.transition.id.localeCompare(b.transition.id),
    );

  for (const candidate of candidates) {
    const toStateId = resolveActionTarget(candidate.transition, currentStateId);
    if (!toStateId || !scope.states[toStateId]) continue;
    return {
      transition: candidate.transition,
      fromStateId: currentStateId,
      toStateId,
    };
  }
  return null;
}
