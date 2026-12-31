import type { PrototypeTransitionEdge } from '../../core/document/types';

export type PrototypeGraphEdgeFilter = 'all' | 'incoming' | 'outgoing';

/** Direction is relative to the selected state, not the source/target UI selection. */
export function matchesPrototypeGraphEdgeFilter(
  edge: Pick<PrototypeTransitionEdge, 'sourceStateId' | 'targetStateId' | 'action'>,
  selectedStateId: string | null,
  filter: PrototypeGraphEdgeFilter,
): boolean {
  if (filter === 'all') return true;
  if (!selectedStateId) return false;

  if (filter === 'outgoing') return edge.sourceStateId === selectedStateId;

  if (edge.targetStateId === selectedStateId) return true;
  if (edge.action.type === 'setState') return edge.action.targetStateId === selectedStateId;
  if (edge.action.type === 'toggleState') {
    return edge.sourceStateId !== selectedStateId
      && (edge.action.stateAId === selectedStateId || edge.action.stateBId === selectedStateId);
  }
  return false;
}
