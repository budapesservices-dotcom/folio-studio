import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type { FolioProject } from '../src/core/document/types';
import {
  applyAnimatedPosesToDocument,
  composeMotionPoseLayers,
} from '../src/engines/animation';
import { resolveNodeEffectiveSvgTransform } from '../src/engines/canvas/transformUtils';
import { buildLivePreviewHtml } from '../src/engines/codegen';
import {
  buildLivePreviewLogicScript,
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createPrototypeRuntime,
  hasActiveNodeTransformOverrides,
} from '../src/engines/prototype';
import { createPreviewDomHarness, createReactTsxHarness } from './helpers/parityRuntimeHarness';

describe('Node Logic transform parity across Canvas, Preview, HTML and React', () => {
  it('keeps a Node Logic transform as the final override after Timeline and State Machine pose collisions', () => {
    const initialProject = createInitialProject('Renderer Transform Parity');
    const initialPage = getActivePage(initialProject);
    const trigger = {
      ...createRectNode(0),
      id: 'transform-trigger',
      name: 'Transform Trigger',
      x: 20,
      y: 20,
      width: 44,
      height: 28,
    };
    const baseTarget = {
      ...createRectNode(1),
      id: 'transform-target',
      name: 'Transform Target',
      x: 40,
      y: 30,
      width: 80,
      height: 40,
    };
    const baseDocument = {
      ...initialPage.document,
      nodes: [trigger, baseTarget],
    };

    // The two motion sources collide on x/opacity. State Machine wins by its
    // source default priority, independent of the array order provided by a renderer.
    const baseNodesById = new Map([[baseTarget.id, baseTarget]]);
    const timeline = {
      id: 'timeline-x-opacity',
      source: 'keyframe-clip' as const,
      blendMode: 'override' as const,
      weight: 1,
      poses: { [baseTarget.id]: { x: 120, opacity: 0.4 } },
    };
    const stateMachine = {
      id: 'state-machine-x-opacity',
      source: 'state-machine' as const,
      blendMode: 'override' as const,
      weight: 1,
      poses: { [baseTarget.id]: { x: 200, opacity: 0.8 } },
    };
    const composed = composeMotionPoseLayers([timeline, stateMachine], { baseNodesById });
    const reversedComposed = composeMotionPoseLayers([stateMachine, timeline], { baseNodesById });
    expect(composed[baseTarget.id]).toEqual(reversedComposed[baseTarget.id]);
    expect(composed[baseTarget.id]?.x).toBe(200);
    expect(composed[baseTarget.id]?.opacity).toBe(0.8);

    const motionDocument = applyAnimatedPosesToDocument(baseDocument, composed);
    const motionTarget = motionDocument.nodes.find((node) => node.id === baseTarget.id)!;
    expect(motionTarget.x).toBe(200);

    const event = createLogicNode({
      id: 'event-transform-target',
      type: 'event.on-click',
      data: { targetNodeId: trigger.id },
    });
    const transform = 'translate(24px, -8px) rotate(15deg) scale(1.2, 0.8)';
    const setLayer = createLogicNode({
      id: 'set-transform-target',
      type: 'action.set-layer',
      data: {
        targetMode: 'override',
        targetNodeId: baseTarget.id,
        property: 'transform',
        transform,
        transformOrigin: 'center',
      },
    });
    const graph = createLogicGraph({
      id: 'graph-transform-renderer-parity',
      name: 'Transform Renderer Parity',
      scope: 'page',
      targetId: initialPage.id,
      nodes: [event, setLayer],
      connections: [
        createLogicConnection({
          id: 'connection-transform-action',
          sourceNodeId: event.id,
          sourcePortId: 'exec',
          targetNodeId: setLayer.id,
          targetPortId: 'exec',
        }),
      ],
    });
    const page = { ...initialPage, document: motionDocument };
    const project: FolioProject = {
      ...initialProject,
      pages: initialProject.pages.map((candidate) => candidate.id === page.id ? page : candidate),
      logicGraphs: [graph],
    };
    const activePage = getActivePage(project);

    // Headless Node Logic runtime is the canonical source of the per-target override.
    const runtime = createPrototypeRuntime(project, { pageId: activePage.id });
    const snapshot = runtime.dispatchNodeEvent(trigger.id, 'click');
    const targetOverride = snapshot.nodeOverrides[baseTarget.id];
    expect(targetOverride?.transform).toBe(transform);
    expect(hasActiveNodeTransformOverrides(snapshot.nodeOverrides)).toBe(true);

    // Canvas SVG adapter receives the same override map after motion composition.
    // Root transforms must stay on SVG DOM while the GPU scene packer lacks parity.
    const canvasResult = resolveNodeEffectiveSvgTransform(motionTarget, snapshot.nodeOverrides);
    expect(canvasResult.hasOverrideTransform).toBe(true);
    expect(canvasResult.svgTransform).toContain('translate(24 -8)');
    expect(canvasResult.svgTransform).toContain('rotate(15)');
    expect(canvasResult.svgTransform).toContain('scale(1.2 0.8)');

    // Live Preview executes the same graph against CSS transforms.
    const previewScript = buildLivePreviewLogicScript(project, activePage);
    expect(previewScript).toBeTruthy();
    const preview = createPreviewDomHarness(previewScript!, [trigger.id, baseTarget.id]);
    preview.click(trigger.id);
    expect(preview.elements.get(baseTarget.id)?.style.transform).toBe(targetOverride?.transform);
    expect(preview.elements.get(baseTarget.id)?.style.transformOrigin).toBe('50% 50%');

    // HTML export contains the same Node Logic runtime and its transform action payload.
    const htmlExport = buildLivePreviewHtml(project, { pageId: activePage.id });
    expect(htmlExport).toContain('runLayerPropertyTween');
    expect(htmlExport).toContain('translate(24px, -8px) rotate(15deg) scale(1.2, 0.8)');

    // React TSX runs the exported action and applies the same final CSS transform/origin.
    const react = createReactTsxHarness(project, activePage.id);
    react.click(trigger.id);
    expect(react.getStyle(baseTarget.id).transform).toBe(targetOverride?.transform);
    expect(react.getStyle(baseTarget.id).transformOrigin).toBe('50% 50%');
  });
});
