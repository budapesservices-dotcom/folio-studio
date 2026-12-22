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
import {
  componentAnimationsNeedPreactFrameFallback,
  evaluateCanvasComponentAnimationFrames,
} from '../src/engines/canvas/componentAnimationFrames';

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
  it('isolates sibling instances that share the same component child IDs', async () => {
    const component = createAutoplayComponent();
    const first = createComponentInstance(component, 100, 80, 'instance-a');
    const second = createComponentInstance(component, 420, 160, 'instance-b');
    const document = {
      ...createEmptyDocument('Main'),
      nodes: [first, second],
    };
    const baseNodesByPath = new Map();

    const frames = await evaluateCanvasComponentAnimationFrames({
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

  it('scopes nested component paths by the full instance ancestry', async () => {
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

    const frames = await evaluateCanvasComponentAnimationFrames({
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
  it('keeps simple transform, color, and uniform rect-radius tracks on the direct DOM path', async () => {
    const component = createAutoplayComponent();
    const instance = createComponentInstance(component, 100, 80, 'direct-instance');
    const baseNode = component.document.nodes[0];
    const directStyleClip = createAnimationClip({
      id: 'direct-style-clip',
      name: 'Color and Move',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'fill-track',
          targetNodeId: baseNode.id,
          property: 'fill',
          keyframes: [
            { id: 'fill-start', timeMs: 0, value: '#ffffff', easing: 'linear' },
            { id: 'fill-end', timeMs: 100, value: '#000000', easing: 'linear' },
          ],
        },
        {
          id: 'stroke-track',
          targetNodeId: baseNode.id,
          property: 'strokeWidth',
          keyframes: [
            { id: 'stroke-start', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'stroke-end', timeMs: 100, value: 4, easing: 'linear' },
          ],
        },
        {
          id: 'radius-track',
          targetNodeId: baseNode.id,
          property: 'radius',
          keyframes: [
            { id: 'radius-start', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'radius-end', timeMs: 100, value: 12, easing: 'linear' },
          ],
        },
      ],
    });
    const directComponent = { ...component, animations: [directStyleClip] };
    expect(componentAnimationsNeedPreactFrameFallback([instance], [directComponent])).toBe(false);
  });

  it('keeps layer-blur tracks without an authored base filter on the Preact fallback', async () => {
    const component = createAutoplayComponent();
    const instance = createComponentInstance(component, 100, 80, 'missing-layer-blur-instance');
    const target = component.document.nodes[0];
    const layerBlurClip = createAnimationClip({
      id: 'missing-layer-blur-clip',
      name: 'Layer Blur Without Base Effect',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [{
        id: 'missing-layer-blur-track',
        targetNodeId: target.id,
        property: 'layerBlur',
        keyframes: [
          { id: 'missing-layer-blur-start', timeMs: 0, value: 8, easing: 'linear' },
          { id: 'missing-layer-blur-end', timeMs: 100, value: 24, easing: 'linear' },
        ],
      }],
    });

    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [layerBlurClip] }]),
    ).toBe(true);
  });

  it('keeps layer-blur tracks with exactly one visible positive base effect on the direct DOM path', async () => {
    const sourceComponent = createAutoplayComponent();
    const sourceNode = sourceComponent.document.nodes[0];
    const baseNode = {
      ...sourceNode,
      effects: [{
        id: 'initial-layer-blur',
        type: 'layer-blur' as const,
        radius: 8,
        visible: true,
      }],
    };
    const component = {
      ...sourceComponent,
      document: { ...sourceComponent.document, nodes: [baseNode] },
    };
    const instance = createComponentInstance(component, 100, 80, 'layer-blur-instance');
    const target = component.document.nodes[0];
    const layerBlurClip = createAnimationClip({
      id: 'layer-blur-direct-clip',
      name: 'Layer Blur',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [{
        id: 'layer-blur-track',
        targetNodeId: target.id,
        property: 'layerBlur',
        keyframes: [
          { id: 'layer-blur-start', timeMs: 0, value: 8, easing: 'linear' },
          { id: 'layer-blur-end', timeMs: 100, value: 24, easing: 'linear' },
        ],
      }],
    });

    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [layerBlurClip] }]),
    ).toBe(false);
  });

  it('keeps multiple visible layer-blur effects on the Preact fallback', async () => {
    const sourceComponent = createAutoplayComponent();
    const sourceNode = sourceComponent.document.nodes[0];
    const baseNode = {
      ...sourceNode,
      effects: [
        { id: 'layer-blur-a', type: 'layer-blur' as const, radius: 8, visible: true },
        { id: 'layer-blur-b', type: 'layer-blur' as const, radius: 12, visible: true },
      ],
    };
    const component = {
      ...sourceComponent,
      document: { ...sourceComponent.document, nodes: [baseNode] },
    };
    const instance = createComponentInstance(component, 100, 80, 'multiple-layer-blur-instance');
    const target = component.document.nodes[0];
    const layerBlurClip = createAnimationClip({
      id: 'multiple-layer-blur-clip',
      name: 'Multiple Layer Blurs',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [{
        id: 'multiple-layer-blur-track',
        targetNodeId: target.id,
        property: 'layerBlur',
        keyframes: [
          { id: 'multiple-layer-blur-start', timeMs: 0, value: 8, easing: 'linear' },
          { id: 'multiple-layer-blur-end', timeMs: 100, value: 24, easing: 'linear' },
        ],
      }],
    });

    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [layerBlurClip] }]),
    ).toBe(true);
  });

  it('keeps zero-start layer-blur tracks on the Preact fallback even when the base filter exists', async () => {
    const sourceComponent = createAutoplayComponent();
    const sourceNode = sourceComponent.document.nodes[0];
    const baseNode = {
      ...sourceNode,
      effects: [{
        id: 'initial-zero-start-layer-blur',
        type: 'layer-blur' as const,
        radius: 8,
        visible: true,
      }],
    };
    const component = {
      ...sourceComponent,
      document: { ...sourceComponent.document, nodes: [baseNode] },
    };
    const instance = createComponentInstance(component, 100, 80, 'zero-layer-blur-instance');
    const target = component.document.nodes[0];
    const layerBlurClip = createAnimationClip({
      id: 'zero-layer-blur-clip',
      name: 'Layer Blur From Zero',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [{
        id: 'zero-layer-blur-track',
        targetNodeId: target.id,
        property: 'layerBlur',
        keyframes: [
          { id: 'zero-layer-blur-start', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'zero-layer-blur-end', timeMs: 100, value: 24, easing: 'linear' },
        ],
      }],
    });

    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [layerBlurClip] }]),
    ).toBe(true);
  });

  it('retains the render fallback for radius tracks that require custom corner paths', async () => {
    const sourceComponent = createAutoplayComponent();
    const sourceNode = sourceComponent.document.nodes[0];
    if (sourceNode.type !== 'rect') throw new Error('Expected a rect component fixture.');
    const baseNode = {
      ...sourceNode,
      style: {
        ...sourceNode.style,
        cornerRadii: { topLeft: 4, topRight: 4, bottomRight: 4, bottomLeft: 4 },
      },
    };
    const component = {
      ...sourceComponent,
      document: { ...sourceComponent.document, nodes: [baseNode] },
    };
    const instance = createComponentInstance(component, 100, 80, 'fallback-instance');
    const advancedClip = createAnimationClip({
      id: 'advanced-style-clip',
      name: 'Custom Corner Radius',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'radius-track',
          targetNodeId: baseNode.id,
          property: 'radius',
          keyframes: [
            { id: 'radius-start', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'radius-end', timeMs: 100, value: 12, easing: 'linear' },
          ],
        },
      ],
    });
    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [advancedClip] }]),
    ).toBe(true);
  });

  it('retains the render fallback for uniform radius tracks when backdrop blur is present', async () => {
    const sourceComponent = createAutoplayComponent();
    const sourceNode = sourceComponent.document.nodes[0];
    if (sourceNode.type !== 'rect') throw new Error('Expected a rect component fixture.');
    const backdropBlurNode = {
      ...sourceNode,
      effects: [{ id: 'backdrop-blur-effect', type: 'backdrop-blur' as const, radius: 8 }],
    };
    const component = {
      ...sourceComponent,
      document: { ...sourceComponent.document, nodes: [backdropBlurNode] },
    };
    const instance = createComponentInstance(component, 100, 80, 'backdrop-blur-fallback-instance');
    const radiusClip = createAnimationClip({
      id: 'backdrop-blur-radius-clip',
      name: 'Blurred Card Radius',
      pageId: 'component-master',
      durationMs: 100,
      loop: true,
      autoplay: true,
      tracks: [{
        id: 'blurred-radius-track',
        targetNodeId: backdropBlurNode.id,
        property: 'radius',
        keyframes: [
          { id: 'blurred-radius-start', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'blurred-radius-end', timeMs: 100, value: 12, easing: 'linear' },
        ],
      }],
    });

    expect(
      componentAnimationsNeedPreactFrameFallback([instance], [{ ...component, animations: [radiusClip] }]),
    ).toBe(true);
  });

});
