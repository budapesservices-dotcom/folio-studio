import { describe, expect, it } from 'vitest';
import type { PrototypeParentScopeInheritance } from '../src/core/document/types';
import {
  resolvePrototypeParentScopeInheritance,
  validatePrototypeScopeInheritancePath,
} from '../src/engines/prototype/prototypeScopeInheritance';
import { MAX_LOGIC_EXECUTION_STEPS } from '../src/engines/prototype/runtimeTypes';

const inheritance: PrototypeParentScopeInheritance = {
  source: 'immediate-parent',
  inheritActiveState: true,
  stateMap: { expanded: 'open' },
  channels: ['pointer.nx', 'pointer.ny'],
  precedence: 'local-wins',
};

describe('Prototype Parent Scope Inheritance runtime', () => {
  it('inherits allowlisted parent state/channels and lets local child values win', () => {
    const result = resolvePrototypeParentScopeInheritance({
      childInstancePath: 'page:home/instance:hero',
      childStateIds: new Set(['closed', 'open']),
      defaultStateId: 'open',
      localActiveStateId: 'closed',
      localChannels: { 'pointer.nx': -0.25, localOnly: 1 },
      parent: {
        instancePath: 'page:home',
        activeStateId: 'expanded',
        channels: { 'pointer.nx': 0.75, 'pointer.ny': -0.5, secret: 99 },
        ancestry: [],
      },
      inheritance,
    });
    expect(result).toMatchObject({
      ok: true,
      activeStateId: 'closed',
      channels: { 'pointer.nx': -0.25, 'pointer.ny': -0.5, localOnly: 1 },
      ancestry: ['page:home'],
    });
  });

  it('isolates two sibling component instances into independent immutable snapshots', () => {
    const parent = {
      instancePath: 'page:home',
      activeStateId: 'expanded',
      channels: { 'pointer.nx': 0.4 },
      ancestry: [],
    };
    const first = resolvePrototypeParentScopeInheritance({
      childInstancePath: 'page:home/heroA',
      childStateIds: new Set(['open']),
      defaultStateId: 'open',
      localActiveStateId: 'open',
      localChannels: {},
      parent,
      inheritance,
    });
    const second = resolvePrototypeParentScopeInheritance({
      childInstancePath: 'page:home/heroB',
      childStateIds: new Set(['open']),
      defaultStateId: 'open',
      localActiveStateId: 'open',
      localChannels: { 'pointer.nx': -0.4 },
      parent,
      inheritance,
    });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.channels['pointer.nx']).toBe(0.4);
      expect(second.channels['pointer.nx']).toBe(-0.4);
      expect(first.channels).not.toBe(second.channels);
    }
  });

  it('rejects cyclic concrete ancestry even when the child does not inherit parent values', () => {
    const result = resolvePrototypeParentScopeInheritance({
      childInstancePath: 'page:home/heroA',
      childStateIds: new Set(['closed', 'open']),
      defaultStateId: 'closed',
      localChannels: {},
      parent: {
        instancePath: 'page:home/heroA/nested',
        activeStateId: 'open',
        channels: {},
        ancestry: ['page:home', 'page:home/heroA'],
      },
    });
    expect(result).toEqual({ ok: false, reason: 'cycle' });
  });

  it('rejects an instance path that re-enters an ancestor and enforces the shared logic step budget', () => {
    const cycle = resolvePrototypeParentScopeInheritance({
      childInstancePath: 'page:home/hero',
      childStateIds: new Set(['open']),
      defaultStateId: 'open',
      localActiveStateId: 'open',
      localChannels: {},
      parent: {
        instancePath: 'page:home/hero/child',
        activeStateId: 'open',
        channels: {},
        ancestry: ['page:home', 'page:home/hero'],
      },
      inheritance,
    });
    expect(cycle).toEqual({ ok: false, reason: 'cycle' });

    const tooDeep = validatePrototypeScopeInheritancePath(
      'page:root/child',
      Array.from({ length: MAX_LOGIC_EXECUTION_STEPS }, (_, index) => 'instance:' + index),
      'instance:immediate',
    );
    expect(tooDeep).toBe(false);
    expect(validatePrototypeScopeInheritancePath('page:root/child', ['page:root'], 'page:root')).toBe(false);
  });
});
