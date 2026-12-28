import { describe, expect, it } from 'vitest';
import type { PrototypeMouseTrackingConfig, PrototypeScopeAST } from '../src/core/document/types';
import {
  normalizePrototypePointer,
  resolvePrototypeActiveTargetNodeId,
  resolvePrototypeFollowerBounds,
  updatePrototypeHysteresisZone,
} from '../src/engines/prototype/prototypePhase3Runtime';

const mouseConfig: PrototypeMouseTrackingConfig = {
  coordinateSpace: 'container',
  normalization: 'signed',
  deadzone: 0.05,
  hysteresis: { enter: 0.2, exit: 0.1 },
  idleTimeoutMs: 500,
  idleDecayMs: 300,
  smoothing: 0.25,
};

describe('Prototype Phase 3 numeric mouse channels', () => {
  it('normalizes container coordinates into signed channels and finite angle/distance', () => {
    const channels = normalizePrototypePointer(mouseConfig, {
      clientX: 150, clientY: 75, viewportWidth: 1000, viewportHeight: 500,
      container: { left: 100, top: 25, width: 200, height: 100 },
    });
    expect(channels['pointer.nx']).toBeCloseTo(-0.5);
    expect(channels['pointer.ny']).toBeCloseTo(0);
    expect(channels['pointer.distance']).toBeCloseTo(0.353553, 5);
    expect(channels['pointer.angle']).toBeCloseTo(Math.PI, 5);
  });

  it('applies deadzone and uses distinct hysteresis entry/exit thresholds', () => {
    let zone: -1 | 0 | 1 = 0;
    zone = updatePrototypeHysteresisZone(zone, 0.19, 0.2, 0.1, 0.05);
    expect(zone).toBe(0);
    zone = updatePrototypeHysteresisZone(zone, 0.22, 0.2, 0.1, 0.05);
    expect(zone).toBe(1);
    zone = updatePrototypeHysteresisZone(zone, 0.16, 0.2, 0.1, 0.05);
    expect(zone).toBe(1);
    zone = updatePrototypeHysteresisZone(zone, 0.08, 0.2, 0.1, 0.05);
    expect(zone).toBe(0);
    zone = updatePrototypeHysteresisZone(zone, -0.24, 0.2, 0.1, 0.05);
    expect(zone).toBe(-1);
  });

  it('returns numeric neutral channels inside the deadzone', () => {
    const channels = normalizePrototypePointer(mouseConfig, {
      clientX: 150, clientY: 75, viewportWidth: 1000, viewportHeight: 500,
      container: { left: 145, top: 70, width: 10, height: 10 },
    });
    expect(channels['pointer.nx']).toBe(0);
    expect(channels['pointer.ny']).toBe(0);
    expect(channels['pointer.distance']).toBe(0);
    expect(channels['pointer.angle']).toBe(0);
  });
});

describe('Prototype Phase 3 active target selection', () => {
  it('uses the active stable node ID, then configured fallback, then initial target', () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'home',
      states: {
        home: { id: 'home', name: 'Home', layer: 'base', propertyOverrides: {}, addedNodeIds: [], activeTargetNodeId: 'home-link', graphPosition: { x: 0, y: 0 } },
        active: { id: 'active', name: 'Active', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], activeTargetNodeId: 'deleted', graphPosition: { x: 0, y: 0 } },
      },
      transitions: {},
      followActiveTarget: { fallbackTargetNodeId: 'fallback-link', motion: { easing: 'ease-out', durationMs: 120 } },
    };
    expect(resolvePrototypeActiveTargetNodeId(scope, 'active', new Set(['fallback-link', 'home-link'])))
      .toBe('fallback-link');
    expect(resolvePrototypeActiveTargetNodeId(scope, 'active', new Set(['home-link'])))
      .toBe('home-link');
    expect(resolvePrototypeActiveTargetNodeId(scope, 'active', new Set(['not-a-target'])))
      .toBeNull();
  });
});


describe('Prototype Phase 3 unit normalization', () => {
  it('uses the center as neutral coordinates for unit normalization', () => {
    const channels = normalizePrototypePointer({
      coordinateSpace: 'viewport',
      normalization: 'unit',
      deadzone: 0.05,
    }, { clientX: 500, clientY: 250, viewportWidth: 1000, viewportHeight: 500 });
    expect(channels['pointer.nx']).toBe(0.5);
    expect(channels['pointer.ny']).toBe(0.5);
    expect(channels['pointer.distance']).toBe(0);
  });
});


describe('Universal Follow Active Target geometry', () => {
  const target = { x: 100, y: 160, width: 130, height: 56 };
  const indicator = { x: 12, y: 24, width: 24, height: 18 };

  it('preserves legacy matchBounds behavior when all new options are omitted', () => {
    expect(resolvePrototypeFollowerBounds(target, indicator, {
      matchBorderRadius: undefined,
    })).toEqual(target);
  });

  it('covers all axes, anchors, and match/fixed dimension combinations with offsets', () => {
    const axes = ['xy', 'x', 'y'] as const;
    const anchors = ['start', 'center', 'end'] as const;
    const dimensionModes = ['match', 'fixed'] as const;
    for (const followAxis of axes) {
      for (const anchorX of anchors) {
        for (const anchorY of anchors) {
          for (const widthMode of dimensionModes) {
            for (const heightMode of dimensionModes) {
              const config = {
                followAxis,
                anchorX,
                anchorY,
                widthMode,
                heightMode,
                fixedWidth: 20,
                fixedHeight: 10,
                offsetX: 7,
                offsetY: -5,
              };
              const result = resolvePrototypeFollowerBounds(target, indicator, config);
              const width = widthMode === 'match' ? target.width : 20;
              const height = heightMode === 'match' ? target.height : 10;
              const expectedX = followAxis === 'y'
                ? indicator.x + 7
                : target.x + (widthMode === 'match' ? 0 : anchorX === 'start' ? 0 : anchorX === 'end'
                  ? target.width - width : (target.width - width) / 2) + 7;
              const expectedY = followAxis === 'x'
                ? indicator.y - 5
                : target.y + (heightMode === 'match' ? 0 : anchorY === 'start' ? 0 : anchorY === 'end'
                  ? target.height - height : (target.height - height) / 2) - 5;
              expect(result).toEqual({
                x: expectedX,
                y: expectedY,
                width,
                height,
              });
            }
          }
        }
      }
    }
  });

  it('keeps the indicator-authored size when fixed dimensions are omitted', () => {
    expect(resolvePrototypeFollowerBounds(
      { x: 100, y: 160, width: 130, height: 56 },
      indicator,
      { followAxis: 'x', widthMode: 'fixed', heightMode: 'fixed', anchorX: 'center', anchorY: 'center' },
    )).toEqual({
      x: 100 + (130 - indicator.width) / 2,
      y: indicator.y,
      width: indicator.width,
      height: indicator.height,
    });
  });
});
