import { describe, expect, it } from 'vitest';
import { runCharacterPhysicsBenchmark } from '../scripts/characterPhysicsBenchmark';

describe('Character Physics benchmark', () => {
  it('records deterministic telemetry without a machine-specific latency threshold', () => {
    const report = runCharacterPhysicsBenchmark({ scale: 'small', samples: 5 });
    const scenario = report.scenarios[0];
    expect(report.scenarios).toHaveLength(1);
    expect(scenario.characterCount).toBe(1);
    expect(scenario.colliderCount).toBe(8);
    expect(scenario.samples).toBe(5);
    expect(scenario.finiteState).toBe(true);
    expect(scenario.deterministicMatch).toBe(true);
    expect(scenario.p99FrameMs).toBeGreaterThanOrEqual(scenario.p50FrameMs);
    expect(scenario.averageSimulatedStepsPerActorFrame).toBeGreaterThan(0);
  });
});
