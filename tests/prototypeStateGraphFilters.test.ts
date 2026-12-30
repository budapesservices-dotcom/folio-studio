import { describe, expect, it } from 'vitest';
import type { PrototypeTransitionEdge } from '../src/core/document/types';
import { matchesPrototypeGraphEdgeFilter } from '../src/app/workspace/prototypeStateGraphFilters';

const edge = (overrides: Partial<PrototypeTransitionEdge> = {}): PrototypeTransitionEdge => ({
  id: 'edge',
  sourceStateId: 'source',
  targetStateId: 'target',
  trigger: { type: 'click' },
  action: { type: 'setState', targetStateId: 'target' },
  motion: { easing: 'ease-out', durationMs: 180 },
  ...overrides,
});

describe('Prototype Map edge direction filter', () => {
  it('keeps all edges when isolation is disabled', () => {
    expect(matchesPrototypeGraphEdgeFilter(edge(), null, 'all')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(edge(), 'unrelated', 'all')).toBe(true);
  });

  it('isolates edges entering the selected state, including action-owned setState targets', () => {
    expect(matchesPrototypeGraphEdgeFilter(edge(), 'target', 'incoming')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(edge({ targetStateId: undefined }), 'target', 'incoming')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(edge(), 'source', 'incoming')).toBe(false);
  });

  it('isolates edges leaving the selected state', () => {
    expect(matchesPrototypeGraphEdgeFilter(edge(), 'source', 'outgoing')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(edge(), 'target', 'outgoing')).toBe(false);
  });

  it('recognizes either toggleState endpoint as an incoming relation', () => {
    const toggleEdge = edge({ action: { type: 'toggleState', stateAId: 'closed', stateBId: 'open' } });
    expect(matchesPrototypeGraphEdgeFilter(toggleEdge, 'closed', 'incoming')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(toggleEdge, 'open', 'incoming')).toBe(true);
    expect(matchesPrototypeGraphEdgeFilter(toggleEdge, 'source', 'incoming')).toBe(false);
  });

  it('shows no directed edges when no state is selected', () => {
    expect(matchesPrototypeGraphEdgeFilter(edge(), null, 'incoming')).toBe(false);
    expect(matchesPrototypeGraphEdgeFilter(edge(), null, 'outgoing')).toBe(false);
  });
});
