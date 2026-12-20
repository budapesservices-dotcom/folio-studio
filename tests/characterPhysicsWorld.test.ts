import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { isDesignNode } from '../src/core/document/validation/nodesAndDocument';
import { collectCharacterPhysicsWorld } from '../src/engines/physics';

describe('Character Physics document world collector', () => {
  const baseDocument = {
    width: 1280,
    height: 720,
    nodes: [] as ReturnType<typeof createRectNode>[],
  };

  it('collects collider flags, surface metadata, terrain, and page boundaries', () => {
    const platform = {
      ...createRectNode(0),
      id: 'platform-main',
      x: 40,
      y: 220,
      width: 360,
      height: 48,
      physicsCollider: true,
      physicsColliderOneWay: true,
      physicsColliderSlope: 'rising-right' as const,
      physicsColliderMaterial: 'ice' as const,
      physicsColliderTerrainMode: 'smooth' as const,
      physicsColliderTerrain: [
        { x: 0, y: 0.9 },
        { x: 0.45, y: 0.2 },
        { x: 1, y: 0.5 },
      ],
    };
    const result = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [platform],
    });
    const collider = result.colliders.find((entry) => entry.id === platform.id);
    expect(collider).toMatchObject({
      x: 40,
      y: 220,
      width: 360,
      height: 48,
      oneWay: true,
      slopeDirection: 'rising-right',
      surfaceMaterial: 'ice',
      terrainMode: 'smooth',
      terrainPoints: platform.physicsColliderTerrain,
    });
    expect(result.colliders.map((entry) => entry.id)).toEqual([
      '__folio-world-left',
      '__folio-world-right',
      '__folio-world-floor',
      platform.id,
    ]);
  });

  it('validates sensor volumes as non-blocking collider nodes', () => {
    const sensor = {
      ...createRectNode(0),
      physicsCollider: true,
      physicsColliderSensor: true,
    };
    expect(isDesignNode(sensor)).toBe(true);
    expect(isDesignNode({ ...sensor, physicsCollider: undefined })).toBe(false);
    expect(isDesignNode({ ...sensor, physicsColliderOneWay: true })).toBe(false);
    expect(isDesignNode({ ...sensor, physicsColliderMoving: true })).toBe(false);
    expect(isDesignNode({ ...sensor, physicsColliderMaterial: 'ice' })).toBe(false);
  });

  it('collects a sensor volume as non-blocking overlap geometry', () => {
    const sensor = {
      ...createRectNode(0),
      id: 'sensor-trigger-zone',
      x: 180,
      y: 140,
      width: 160,
      height: 120,
      physicsCollider: true,
      physicsColliderSensor: true,
    };
    const result = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [sensor],
    }, { includeBoundaries: false });
    expect(result.colliders).toEqual([{
      id: sensor.id,
      x: 180,
      y: 140,
      width: 160,
      height: 120,
      enabled: true,
      sensor: true,
    }]);
  });

  it('excludes hidden, off-canvas, and non-collider nodes', () => {
    const hiddenParent = {
      ...createRectNode(0),
      id: 'hidden-parent',
      visible: false,
    };
    const hiddenChild = {
      ...createRectNode(1),
      id: 'hidden-child',
      parentId: hiddenParent.id,
      physicsCollider: true,
    };
    const offCanvas = {
      ...createRectNode(2),
      id: 'off-canvas',
      onCanvas: false,
      physicsCollider: true,
    };
    const regular = {
      ...createRectNode(3),
      id: 'regular',
    };
    const result = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [hiddenParent, hiddenChild, offCanvas, regular],
    }, { includeBoundaries: false });
    expect(result.colliders).toEqual([]);
  });

  it('clips collider bounds to the effective clipping ancestor', () => {
    const parent = {
      ...createRectNode(0),
      id: 'clip-parent',
      x: 20,
      y: 30,
      width: 100,
      height: 80,
      isContainer: true,
      clipContent: true,
    };
    const child = {
      ...createRectNode(1),
      id: 'clipped-platform',
      x: 90,
      y: 70,
      width: 60,
      height: 30,
      parentId: parent.id,
      physicsCollider: true,
      physicsColliderTerrain: [
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 },
      ],
    };
    const result = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [parent, child],
    }, { includeBoundaries: false });
    expect(result.colliders).toHaveLength(1);
    expect(result.colliders[0]).toMatchObject({
      id: child.id,
      x: 90,
      y: 70,
      width: 30,
      height: 30,
      terrainPoints: [
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 },
      ],
    });
  });

  it('measures moving collider displacement and velocity between samples', () => {
    const moving = {
      ...createRectNode(0),
      id: 'moving-platform',
      x: 100,
      y: 250,
      width: 120,
      height: 20,
      physicsCollider: true,
      physicsColliderMoving: true,
    };
    const first = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [moving],
    }, { includeBoundaries: false });
    const nextNode = { ...moving, x: 104, y: 256 };
    const second = collectCharacterPhysicsWorld({
      ...baseDocument,
      nodes: [nextNode],
    }, {
      includeBoundaries: false,
      previousPositionsById: first.nextPositionsById,
      deltaMs: 16,
    });
    expect(first.nextPositionsById[moving.id]).toEqual({ x: 100, y: 250 });
    expect(second.colliders[0]).toMatchObject({
      motionDeltaX: 4,
      motionDeltaY: 6,
      velocityX: 250,
      velocityY: 375,
    });
  });
});
