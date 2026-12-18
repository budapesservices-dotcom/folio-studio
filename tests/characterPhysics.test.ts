import { describe, expect, it } from 'vitest';
import {
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsCollider,
} from '../src/engines/rig/characterPhysics';

const floor: CharacterPhysicsCollider = {
  id: 'floor',
  x: -500,
  y: 100,
  width: 1000,
  height: 40,
};

describe('Deterministic character physics', () => {
  it('uses a bounded fixed-step accumulator and produces repeatable gravity motion', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 0, width: 20, height: 20 });
    const config = { gravity: 1000, fixedStepMs: 10, maxSubSteps: 12, maxFallSpeed: 2000 };
    const first = stepCharacterPhysics(initial, 50, {}, [], config);
    const second = stepCharacterPhysics(initial, 50, {}, [], config);

    expect(first.simulatedSteps).toBe(5);
    expect(first.state.y).toBeCloseTo(1.5, 6);
    expect(first.state).toEqual(second.state);
  });

  it('detects a floor contact and stops downward velocity', () => {
    const initial = createCharacterPhysicsState({
      x: 10, y: 80, width: 20, height: 20, velocityY: 200,
    });
    const result = stepCharacterPhysics(
      initial,
      40,
      {},
      [floor],
      { gravity: 0, fixedStepMs: 10, maxSubSteps: 8 },
    );

    expect(result.state.y).toBe(80);
    expect(result.state.velocityY).toBe(0);
    expect(result.state.grounded).toBe(true);
    expect(result.contacts.ground).toBe(true);
  });

  it('buffers a jump from the ground and supports a short coyote window', () => {
    const standing = createCharacterPhysicsState({
      x: 0, y: 80, width: 20, height: 20, grounded: true,
    });
    const jumped = stepCharacterPhysics(
      standing,
      10,
      { jumpPressed: true },
      [floor],
      { gravity: 0, fixedStepMs: 10, jumpVelocity: 500 },
    );
    expect(jumped.state.grounded).toBe(false);
    expect(jumped.state.velocityY).toBe(-500);

    const fallingOffEdge = createCharacterPhysicsState({
      x: 0, y: 0, width: 20, height: 20, grounded: true,
    });
    const leftGround = stepCharacterPhysics(
      fallingOffEdge,
      10,
      {},
      [],
      { gravity: 0, fixedStepMs: 10, coyoteTimeMs: 80 },
    );
    const coyoteJump = stepCharacterPhysics(
      leftGround.state,
      10,
      { jumpPressed: true },
      [],
      { gravity: 0, fixedStepMs: 10, coyoteTimeMs: 80, jumpVelocity: 400 },
    );
    expect(coyoteJump.state.velocityY).toBe(-400);
  });

  it('collision-tests root motion and reports only the displacement that was applied', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 0, width: 10, height: 10 });
    const wall: CharacterPhysicsCollider = {
      id: 'wall', x: 10, y: -20, width: 20, height: 100,
    };
    const blocked = stepCharacterPhysics(
      initial,
      20,
      { rootMotionDelta: { x: 20, y: 0 } },
      [wall],
      { gravity: 0, fixedStepMs: 10 },
    );
    expect(blocked.state.x).toBe(0);
    expect(blocked.appliedRootMotion.x).toBe(0);
    expect(blocked.contacts.right).toBe(true);

    const open = stepCharacterPhysics(
      initial,
      20,
      { rootMotionDelta: { x: 6, y: 0 } },
      [],
      { gravity: 0, fixedStepMs: 10 },
    );
    expect(open.state.x).toBeCloseTo(6, 6);
    expect(open.appliedRootMotion.x).toBeCloseTo(6, 6);
  });

  it('caps catch-up work after a long frame stall instead of entering a spiral', () => {
    const initial = createCharacterPhysicsState({ width: 10, height: 10 });
    const result = stepCharacterPhysics(
      initial,
      1000,
      {},
      [],
      { fixedStepMs: 10, maxSubSteps: 4 },
    );
    expect(result.simulatedSteps).toBe(4);
    expect(result.droppedTimeMs).toBe(960);
  });
});
