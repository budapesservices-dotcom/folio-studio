import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import type { RigDefinition } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';

function makeSpringRig(spring?: RigDefinition['bones'][number]['spring']): RigDefinition {
  return {
    id: 'rig-spring-validation',
    name: 'Spring Validation Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 24 },
      joint: { type: 'free' },
      capabilities: { elasticSpring: true },
      ...(spring ? { spring } : {}),
    }],
    bindings: [],
  };
}

function withRig(rig: RigDefinition) {
  const project = createInitialProject('Spring Rig Validation');
  const page = project.pages[0];
  return {
    ...project,
    pages: project.pages.map((item) => item.id === page.id
      ? { ...item, document: { ...item.document, rigs: [rig] } }
      : item),
  };
}

describe('.flop spring capability validation and compatibility', () => {
  it('keeps old documents valid when spring tuning is absent', () => {
    expect(validateProject(withRig(makeSpringRig())).ok).toBe(true);
  });

  it('accepts finite spring tuning within the runtime domain', () => {
    expect(validateProject(withRig(makeSpringRig({
      stiffness: 240,
      damping: 24,
      mass: 1.5,
      rotation: true,
      translation: true,
      maxOffset: 28,
    }))).ok).toBe(true);
  });

  it('rejects non-positive stiffness, mass and maximum offset', () => {
    for (const spring of [
      { stiffness: 0 },
      { mass: 0 },
      { maxOffset: -1 },
    ]) {
      expect(validateProject(withRig(makeSpringRig(spring))).ok).toBe(false);
    }
  });

  it('rejects invalid damping, non-finite tuning and unknown fields', () => {
    expect(validateProject(withRig(makeSpringRig({ damping: -1 }))).ok).toBe(false);
    expect(validateProject(withRig(makeSpringRig({ stiffness: Number.POSITIVE_INFINITY }))).ok).toBe(false);
    expect(validateProject(withRig(makeSpringRig({ experimental: true } as unknown as NonNullable<RigDefinition['bones'][number]['spring']>))).ok).toBe(false);
  });
});
