import { describe, expect, it } from 'vitest';
import {
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type PhysicsCollider2D,
} from '../src/engines/character';

describe('native Character Controller 2D physics', () => {
  it('detects a floor, resolves penetration, and holds grounded state', () => {
    const floor: PhysicsCollider2D = { id: 'floor', x: -100, y: 40, width: 300, height: 20 };
    const initial = createCharacterPhysicsState(10, 0);
    const result = stepCharacterPhysics(
      initial,
      {},
      { gravityY: 1800, colliders: [floor] },
      180,
      { bodyWidth: 20, bodyHeight: 20, maxSubSteps: 32 },
    );

    expect(result.contacts.grounded).toBe(true);
    expect(result.state.y).toBeCloseTo(20, 4);
    expect(result.state.velocityY).toBe(0);
    expect(result.contacts.colliderIds).toContain('floor');
    expect(result.rootMotionDelta.y).toBeCloseTo(result.state.y - initial.y, 4);
  });

  it('sweeps against a wall instead of tunnelling through it', () => {
    const wall: PhysicsCollider2D = { id: 'wall', x: 30, y: -10, width: 20, height: 80 };
    const result = stepCharacterPhysics(
      createCharacterPhysicsState(0, 0),
      { moveX: 1 },
      { gravityY: 0, colliders: [wall] },
      100,
      {
        bodyWidth: 20,
        bodyHeight: 20,
        walkSpeed: 400,
        groundAcceleration: 5000,
        maxSubSteps: 32,
      },
    );

    expect(result.contacts.hitRightWall).toBe(true);
    expect(result.state.x).toBeCloseTo(10, 4);
    expect(result.state.velocityX).toBe(0);
  });

  it('lands on one-way platforms from above but does not block upward travel', () => {
    const platform: PhysicsCollider2D = {
      id: 'platform',
      x: -50,
      y: 40,
      width: 120,
      height: 8,
      oneWay: true,
    };
    const falling = stepCharacterPhysics(
      createCharacterPhysicsState(0, 0),
      {},
      { gravityY: 1800, colliders: [platform] },
      180,
      { bodyWidth: 20, bodyHeight: 20, maxSubSteps: 32 },
    );
    expect(falling.contacts.grounded).toBe(true);
    expect(falling.state.y).toBeCloseTo(20, 4);

    const risingState = { ...createCharacterPhysicsState(0, 60), velocityY: -500 };
    const rising = stepCharacterPhysics(
      risingState,
      { jumpHeld: true },
      { gravityY: 0, colliders: [platform] },
      50,
      { bodyWidth: 20, bodyHeight: 20, maxSubSteps: 16 },
    );
    expect(rising.state.y).toBeLessThan(60);
    expect(rising.contacts.grounded).toBe(false);
  });

  it('uses jump buffering when landing occurs during the input buffer window', () => {
    const floor: PhysicsCollider2D = { id: 'floor', x: -100, y: 30, width: 300, height: 20 };
    const result = stepCharacterPhysics(
      createCharacterPhysicsState(0, 0),
      { jumpPressed: true, jumpHeld: true },
      { gravityY: 1800, colliders: [floor] },
      180,
      { bodyWidth: 20, bodyHeight: 30, maxSubSteps: 32, jumpBufferMs: 180 },
    );

    expect(result.state.grounded).toBe(false);
    expect(result.state.velocityY).toBeLessThan(0);
  });
});
