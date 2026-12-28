import type {
  PrototypeScopeAST,
  PrototypeTransitionEdge,
  PrototypeActiveTargetBinding,
} from '../../core/document/types';

export type PrototypeScopeEventType =
  | 'click' | 'doubleClick' | 'pointerEnter' | 'pointerLeave'
  | 'pointerDown' | 'pointerUp' | 'focus' | 'blur';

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

function triggerForEvent(type: PrototypeScopeEventType): 'click' | 'doubleClick' | 'hover' | 'focus' | 'pointerDown' | null {
  if (type === 'doubleClick') return 'doubleClick';
  if (type === 'pointerEnter') return 'hover';
  if (type === 'focus') return 'focus';
  if (type === 'pointerDown') return 'pointerDown';
  if (type === 'pointerLeave' || type === 'pointerUp' || type === 'blur') return null;
  return 'click';
}

const TRIGGER_PRIORITY: Record<'pointerDown' | 'focus' | 'hover' | 'click' | 'doubleClick', number> = {
  pointerDown: 500, focus: 400, hover: 300, doubleClick: 200, click: 100,
};

function bindingTriggerForEvent(
  binding: PrototypeActiveTargetBinding,
  eventTrigger: ReturnType<typeof triggerForEvent>,
): boolean {
  return (binding.trigger ?? 'click') === eventTrigger;
}

function createActiveTargetBindingTransition(
  binding: PrototypeActiveTargetBinding,
  currentStateId: string,
): PrototypeTransitionEdge {
  const trigger = binding.trigger ?? 'click';
  return {
    id: `active-target-binding:${binding.itemNodeId}:${binding.targetStateId}:${trigger}`,
    sourceStateId: currentStateId,
    sourceNodeId: binding.itemNodeId,
    targetStateId: binding.targetStateId,
    trigger: trigger === 'hover'
      ? { type: 'hover', reversible: true }
      : trigger === 'focus'
        ? { type: 'focus', reversible: true }
        : { type: 'click' },
    action: { type: 'setState', targetStateId: binding.targetStateId },
    motion: { easing: 'ease-out', durationMs: 180 },
  };
}

function resolveActiveTargetBinding(
  scope: PrototypeScopeAST,
  currentStateId: string,
  triggerType: ReturnType<typeof triggerForEvent>,
  nodePath: readonly string[],
): PrototypeScopeTransitionMatch | null {
  if (!triggerType || triggerType === 'doubleClick' || triggerType === 'pointerDown') return null;
  for (const nodeId of nodePath) {
    const binding = scope.activeTargetBindings?.find((item) =>
      item.itemNodeId === nodeId && bindingTriggerForEvent(item, triggerType));
    if (!binding || !scope.states[binding.targetStateId] || binding.targetStateId === currentStateId) continue;
    const transition = createActiveTargetBindingTransition(binding, currentStateId);
    return { transition, fromStateId: currentStateId, toStateId: binding.targetStateId };
  }
  return null;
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

  const triggerType = triggerForEvent(event.type);
  if (!triggerType) return null;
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
      TRIGGER_PRIORITY[b.transition.trigger.type as keyof typeof TRIGGER_PRIORITY] -
        TRIGGER_PRIORITY[a.transition.trigger.type as keyof typeof TRIGGER_PRIORITY] ||
      a.depth - b.depth ||
      a.transition.id.localeCompare(b.transition.id),
    );

  // Explicit node-scoped edges keep priority. Declarative item bindings then
  // route any matching item from every current state without persisted N×(N−1) edges.
  for (const candidate of candidates.filter((entry) => Number.isFinite(entry.depth))) {
    const toStateId = resolveActionTarget(candidate.transition, currentStateId);
    if (!toStateId || !scope.states[toStateId]) continue;
    const sourceLayer = scope.states[currentStateId]?.layer;
    const targetLayer = scope.states[toStateId]?.layer;
    const isActiveTargetBinding = candidate.transition.id.startsWith('active-target-binding:');
    if (
      !isActiveTargetBinding &&
      (candidate.transition.trigger.type === 'hover' ||
        candidate.transition.trigger.type === 'focus' ||
        (candidate.transition.trigger.type === 'pointerDown' && candidate.transition.trigger.reversible)) &&
      (sourceLayer !== 'base' || targetLayer !== 'modifier')
    ) continue;
    return { transition: candidate.transition, fromStateId: currentStateId, toStateId };
  }

  const bindingMatch = resolveActiveTargetBinding(scope, currentStateId, triggerType, nodePath);
  if (bindingMatch) return bindingMatch;

  for (const candidate of candidates.filter((entry) => !Number.isFinite(entry.depth))) {
    const toStateId = resolveActionTarget(candidate.transition, currentStateId);
    if (!toStateId || !scope.states[toStateId]) continue;
    const sourceLayer = scope.states[currentStateId]?.layer;
    const targetLayer = scope.states[toStateId]?.layer;
    if (
      (candidate.transition.trigger.type === 'hover' ||
        candidate.transition.trigger.type === 'focus' ||
        (candidate.transition.trigger.type === 'pointerDown' && candidate.transition.trigger.reversible)) &&
      (sourceLayer !== 'base' || targetLayer !== 'modifier')
    ) continue;
    return { transition: candidate.transition, fromStateId: currentStateId, toStateId };
  }
  return null;
}


export interface PrototypeScopeActionMatch {
  readonly transition: PrototypeTransitionEdge;
  readonly fromStateId: string;
}

/** Selects one deterministic edge for state changes and side effects alike. */
export function resolvePrototypeScopeAction(
  scope: PrototypeScopeAST | undefined,
  currentStateId: string,
  event: PrototypeScopeEvent,
): PrototypeScopeActionMatch | null {
  if (!scope || !scope.states[currentStateId]) return null;
  const triggerType = triggerForEvent(event.type);
  if (!triggerType) return null;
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
      TRIGGER_PRIORITY[b.transition.trigger.type as keyof typeof TRIGGER_PRIORITY] -
        TRIGGER_PRIORITY[a.transition.trigger.type as keyof typeof TRIGGER_PRIORITY] ||
      a.depth - b.depth ||
      a.transition.id.localeCompare(b.transition.id),
    );
  const winner = candidates[0];
  return winner ? { transition: winner.transition, fromStateId: currentStateId } : null;
}

/** Resolve a transition from the shared Scroll Experience progress event. */
export function resolvePrototypeScrollTransition(
  scope: PrototypeScopeAST | undefined,
  currentStateId: string,
  sectionId: string,
  progress: number,
  instanceId?: string | null,
): PrototypeScopeActionMatch | null {
  if (!scope || !scope.states[currentStateId] || !Number.isFinite(progress)) return null;
  const winner = Object.values(scope.transitions)
    .filter((edge) => edge.sourceStateId === currentStateId &&
      edge.trigger.type === 'scrollTrigger' &&
      (edge.trigger.sectionId === sectionId ||
        (instanceId !== undefined && instanceId !== null && sectionId === `${instanceId}__${edge.trigger.sectionId}`)) &&
      (edge.trigger.targetInstanceId === undefined || edge.trigger.targetInstanceId === instanceId ||
        (instanceId !== undefined && instanceId !== null && instanceId.endsWith(`__${edge.trigger.targetInstanceId}`))) &&
      (edge.action.type !== 'setState' || !edge.action.targetInstanceId ||
        edge.action.targetInstanceId === instanceId ||
        (instanceId !== undefined && instanceId !== null && instanceId.endsWith(`__${edge.action.targetInstanceId}`))) &&
      progress >= edge.trigger.start &&
      progress <= edge.trigger.end)
    .sort((a, b) => a.id.localeCompare(b.id))[0];
  return winner ? { transition: winner, fromStateId: currentStateId } : null;
}
