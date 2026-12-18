import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { validateProject } from '../src/core/document/validation';
import { buildCharacterPhysicsWorld } from '../src/engines/character';

describe('document-authored character physics world', () => {
  it('includes only explicit enabled colliders and resolves their world bounds', () => {
    const project = createInitialProject('Physics World');
    const floor = {
      ...createRectNode(),
      id: 'floor',
      x: 20,
      y: 160,
      width: 300,
      height: 18,
      physicsBody: { kind: 'solid' as const },
    };
    const decoration = { ...createRectNode(), id: 'decoration', x: 12, y: 20 };
    const disabled = {
      ...createRectNode(),
      id: 'disabled',
      physicsBody: { kind: 'solid' as const, enabled: false },
    };
    const document = {
      ...project.pages[0].document,
      nodes: [floor, decoration, disabled],
    };
    const world = buildCharacterPhysicsWorld(document);

    expect(world.colliders).toHaveLength(1);
    expect(world.colliders[0]).toMatchObject({
      id: 'floor',
      x: 20,
      y: 160,
      width: 300,
      height: 18,
      oneWay: false,
    });
  });

  it('uses the transformed world AABB for rotated collider nodes', () => {
    const project = createInitialProject('Rotated Physics');
    const platform = {
      ...createRectNode(),
      id: 'rotated-platform',
      x: 40,
      y: 80,
      width: 120,
      height: 12,
      rotation: 90,
      physicsBody: { kind: 'one-way-platform' as const },
    };
    const world = buildCharacterPhysicsWorld({
      ...project.pages[0].document,
      nodes: [platform],
    });
    expect(world.colliders).toHaveLength(1);
    expect(world.colliders[0].oneWay).toBe(true);
    expect(world.colliders[0].width).toBeCloseTo(12, 3);
    expect(world.colliders[0].height).toBeCloseTo(120, 3);
  });

  it('rejects unknown collider kinds during canonical project validation', () => {
    const project = createInitialProject('Invalid Physics Body');
    const invalid = {
      ...createRectNode(),
      id: 'invalid-physics',
      physicsBody: { kind: 'ghost', strange: true },
    } as unknown as typeof project.pages[number]['document']['nodes'][number];
    const next = {
      ...project,
      pages: project.pages.map((page, index) => index === 0
        ? { ...page, document: { ...page.document, nodes: [invalid] } }
        : page),
    };
    expect(validateProject(next).ok).toBe(false);
  });
});
