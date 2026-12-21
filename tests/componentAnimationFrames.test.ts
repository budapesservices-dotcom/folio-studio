import { describe, expect, it } from 'vitest';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  createEmptyDocument,
  createRectNode,
} from '../src/core/document/factory';
import { createAnimationClip } from '../src/engines/animation/evaluator';
import { evaluateCanvasComponentAnimationFrames } from '../src/engines/canvas/componentAnimationFrames';

function createAutoplayComponent() {
  const masterNode = {
    ...createRectNode(0),
    id: 'shared-child-node',
    x: 20,
    y: 30,
    width: 60,
    height: 40,
  };
  const base = buildComponentDefinitionFromNodes(
    [masterNode],
    [masterNode.id],
    'Animated Child',
    { id: 'animated-child-component' },
  )!;
  const childId = base.document.nodes[0].id;
  const clip = createAnimationClip({
    id: 'autoplay-child-x',
    name: 'Move Child',
    pageId: 'component-master',
    durationMs: 100,
    loop: true,
    autoplay: true,
    tracks: [{
      id: 'child-x-track',
      targetNodeId: childId,
      property: 'x',
      keyframes: [
        { id: 'child-x-start', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'child-x-end', timeMs: 100, value: 100, easing: 'linear' },
      ],
    }],
  });
  return { ...base, animations: [clip] };
}

describe('Canvas component animation frame evaluation', () => {
  it('isolates sibling instances that share the same component child IDs', () => {
    const component = createAutoplayComponent();
    const first = createComponentInstance(component, 100, 80, 'instance-a');
    const second = createComponentInstance(component, 420, 160, 'instance-b');
    const document = {
      ...createEmptyDocument('Main'),
      nodes: [first, second],
    };
    const baseNodesByPath = new Map();

    const frames = evaluateCanvasComponentAnimationFrames({
      document,
      components: [component],
      timeMs: 50,
      baseNodesByPath,
    });

    expect(frames.map((frame) => frame.instancePath)).toEqual(['instance-a', 'instance-b']);
    expect(frames[0].baseNodes[0].id).toBe(frames[1].baseNodes[0].id);
    expect(frames[0].nodes[0].x).toBeCloseTo(50, 4);
    expect(frames[1].nodes[0].x).toBeCloseTo(50, 4);
    expect(baseNodesByPath.size).toBe(2);
  });

  it('scopes nested component paths by the full instance ancestry', () => {
    const childComponent = createAutoplayComponent();
    const nestedInstance = createComponentInstance(
      childComponent,
      24,
      18,
      'nested-instance',
    );
    const parentComponent = buildComponentDefinitionFromNodes(
      [nestedInstance],
      [nestedInstance.id],
      'Parent Component',
      { id: 'parent-component' },
    )!;
    const first = createComponentInstance(parentComponent, 0, 0, 'parent-a');
    const second = createComponentInstance(parentComponent, 300, 0, 'parent-b');

    const frames = evaluateCanvasComponentAnimationFrames({
      document: {
        ...createEmptyDocument('Main'),
        nodes: [first, second],
      },
      components: [parentComponent, childComponent],
      timeMs: 50,
      baseNodesByPath: new Map(),
    });

    expect(frames.map((frame) => frame.instancePath)).toEqual([
      'parent-a',
      'parent-a__nested-instance',
      'parent-b',
      'parent-b__nested-instance',
    ]);
    expect(frames[1].nodes[0].x).toBeCloseTo(50, 4);
    expect(frames[3].nodes[0].x).toBeCloseTo(50, 4);
  });
});
