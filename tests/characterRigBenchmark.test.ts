import { describe, expect, it } from 'vitest';
import { runCharacterRigBenchmark } from '../scripts/characterRigBenchmark';

describe('Integrated Character Physics + Rig + Secondary Motion benchmark', () => {
  it('evaluates the complete kernel pipeline deterministically without a machine-specific latency threshold', () => {
    const report = runCharacterRigBenchmark({ scale: 'small', samples: 8 });
    const scenario = report.scenarios[0];

    expect(report.scenarios).toHaveLength(1);
    expect(scenario.characterCount).toBe(1);
    expect(scenario.colliderCount).toBe(8);
    expect(scenario.bonesPerCharacter).toBe(6);
    expect(scenario.springBonesPerCharacter).toBe(3);
    expect(scenario.totalBones).toBe(6);
    expect(scenario.samples).toBe(8);
    expect(scenario.finiteState).toBe(true);
    expect(scenario.deterministicMatch).toBe(true);
    expect(scenario.p99FrameMs).toBeGreaterThanOrEqual(scenario.p50FrameMs);
    expect(scenario.averagePhysicsStepsPerActorFrame).toBeGreaterThan(0);
    expect(scenario.maxSpringAngleDeg).toBeGreaterThan(0);
    expect(scenario.maxSpringAngularVelocityDegPerSecond).toBeGreaterThan(0);
  });
});
