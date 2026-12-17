import { describe, expect, it } from 'vitest';
import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createRectNode,
} from '../src/core/document/factory';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  clearMorphPairCache,
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
} from '../src/core/document/pathMorph';
import { validateProject } from '../src/core/document/validation';
import type {
  AnimationClip,
  ComponentDefinition,
  FolioDocument,
  FolioProject,
  LogicGraph,
} from '../src/core/document/types';
import {
  applyAnimatedPosesToDocument,
  buildLivePreviewAnimationPayload,
  buildNodeSvgSmilAnimationsForClips,
  compilePageAnimationsCss,
  createAnimationClip,
  documentHasAnyAnimations,
  evaluateClipAtTime,
  evaluateComponentDocumentAtTime,
  evaluateComponentPosesAtTime,
  getEffectivePageAnimationDurationMs,
  getPreparedAnimationClip,
  getPreparedTransformHierarchy,
  resolveClipSampleTimeMs,
  resolveComponentClipsPlaybackPolicy,
  resolvePageMotionClipIndex,
} from '../src/engines/animation';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { createPrototypeRuntime } from '../src/engines/prototype/runtime';
import { validateLogicGraphSemantics } from '../src/engines/prototype/validator';
import { compilePageLogicRuntimeConfig } from '../src/engines/prototype/parity';
import { serializeDocumentToSvgString } from '../src/app/visualExport';
import { createComponentCanvasBufferProject } from '../src/app/componentCanvasSync';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';

function makeTwoNodeComponent(id: string, name: string): {
  component: ComponentDefinition;
  nodeAId: string;
  nodeBId: string;
} {
  const rectA = {
    ...createRectNode(0),
    id: `${id}-raw-a`,
    name: 'Box A',
    x: 10,
    y: 12,
    width: 60,
    height: 40,
    opacity: 1,
    rotation: 0,
  };
  const rectB = {
    ...createEllipseNode(1),
    id: `${id}-raw-b`,
    name: 'Dot B',
    x: 90,
    y: 20,
    width: 44,
    height: 44,
    opacity: 1,
    rotation: 0,
  };
  const built = buildComponentDefinitionFromNodes([rectA, rectB], [rectA.id, rectB.id], name)!;
  const component: ComponentDefinition = {
    ...built,
    id,
  };
  return {
    component,
    nodeAId: component.document.nodes[0].id,
    nodeBId: component.document.nodes[1].id,
  };
}

describe('FOLIO Motion Phase 1 Closeout — Multi-Clip Consistency & Cross-Runtime Parity', () => {
  it('evaluates 2+ component clips simultaneously across different nodes, different properties on the same node, and deterministic last-clip-wins on colliding properties', () => {
    const { component, nodeAId, nodeBId } = makeTwoNodeComponent('comp-multi-compose', 'Multi Compose');
    const baseA = component.document.nodes[0];
    const baseB = component.document.nodes[1];

    // Clip 1: moves nodeA.x (0->100 over 1000ms) & fades nodeA.opacity (1->0.2)
    const clip1 = createAnimationClip({
      id: 'clip-base',
      name: 'Base Motion',
      pageId: 'component-master',
      durationMs: 1000,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'tr-c1-ax',
          targetNodeId: nodeAId,
          property: 'x',
          keyframes: [
            { id: 'kf-1', timeMs: 0, value: baseA.x, easing: 'linear' },
            { id: 'kf-2', timeMs: 1000, value: baseA.x + 100, easing: 'linear' },
          ],
        },
        {
          id: 'tr-c1-aop',
          targetNodeId: nodeAId,
          property: 'opacity',
          keyframes: [
            { id: 'kf-3', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'kf-4', timeMs: 1000, value: 0.2, easing: 'linear' },
          ],
        },
      ],
    });

    // Clip 2: moves nodeB.y (+80 over 1000ms), rotates nodeA (+90 over 1000ms — different prop on same node),
    // AND collides on nodeA.x (+200 over 1000ms — later clip MUST deterministically win).
    const clip2 = createAnimationClip({
      id: 'clip-overlay',
      name: 'Overlay Motion',
      pageId: 'component-master',
      durationMs: 1000,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'tr-c2-by',
          targetNodeId: nodeBId,
          property: 'y',
          keyframes: [
            { id: 'kf-5', timeMs: 0, value: baseB.y, easing: 'linear' },
            { id: 'kf-6', timeMs: 1000, value: baseB.y + 80, easing: 'linear' },
          ],
        },
        {
          id: 'tr-c2-arot',
          targetNodeId: nodeAId,
          property: 'rotation',
          keyframes: [
            { id: 'kf-7', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'kf-8', timeMs: 1000, value: 90, easing: 'linear' },
          ],
        },
        {
          id: 'tr-c2-ax-override',
          targetNodeId: nodeAId,
          property: 'x',
          keyframes: [
            { id: 'kf-9', timeMs: 0, value: baseA.x, easing: 'linear' },
            { id: 'kf-10', timeMs: 1000, value: baseA.x + 200, easing: 'linear' },
          ],
        },
      ],
    });

    const animations = [clip1, clip2];
    const poses500 = evaluateComponentPosesAtTime(animations, 500);
    // Clip 1 opacity (non-colliding on nodeA) + Clip 2 rotation (different prop on nodeA)
    // + Clip 2 x (colliding prop on nodeA: last-clip-wins -> baseA.x + 100, NOT +50)
    // + Clip 2 y (different node nodeB)
    expect(poses500[nodeAId]?.opacity).toBeCloseTo(0.6, 2);
    expect(poses500[nodeAId]?.rotation).toBeCloseTo(45, 2);
    expect(poses500[nodeAId]?.x).toBeCloseTo(baseA.x + 100, 2);
    expect(poses500[nodeBId]?.y).toBeCloseTo(baseB.y + 40, 2);

    const evaluatedDoc = evaluateComponentDocumentAtTime(component.document, animations, 500);
    const evalA = evaluatedDoc.nodes.find((n) => n.id === nodeAId)!;
    const evalB = evaluatedDoc.nodes.find((n) => n.id === nodeBId)!;
    expect(evalA.opacity).toBeCloseTo(0.6, 2);
    expect(evalA.rotation).toBeCloseTo(45, 2);
    expect(evalA.x).toBeCloseTo(baseA.x + 100, 2);
    expect(evalB.y).toBeCloseTo(baseB.y + 40, 2);

    // SVG SMIL multi-clip parity: nodeA receives opacity from clip1, rotation+x from clip2 (NOT colliding x from clip1)
    const smilA = buildNodeSvgSmilAnimationsForClips(baseA, animations, component.document.nodes);
    expect(smilA).not.toBeNull();
    expect(smilA!.wrapperSmilMarkup).toContain('attributeName="opacity"');
    expect(smilA!.wrapperSmilMarkup).toContain('type="rotate"');
    // Winning translate delta for clip2 is 0->200, NOT clip1's 0->100
    expect(smilA!.wrapperSmilMarkup).toContain('200 0');
    expect(smilA!.wrapperSmilMarkup).not.toContain('100 0');

    const smilB = buildNodeSvgSmilAnimationsForClips(baseB, animations, component.document.nodes);
    expect(smilB).not.toBeNull();
    expect(smilB!.wrapperSmilMarkup).toContain('0 80');
  });

  it('strictly respects mixed autoplay and loop combinations without silently mutating stored clip flags', () => {
    const { component, nodeAId, nodeBId } = makeTwoNodeComponent('comp-mixed-flags', 'Mixed Flags');
    const baseA = component.document.nodes[0];
    const baseB = component.document.nodes[1];

    const clipAutoLoop = createAnimationClip({
      id: 'clip-auto-loop',
      name: 'Auto Loop',
      pageId: 'component-master',
      durationMs: 1000,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'tr-al',
          targetNodeId: nodeAId,
          property: 'x',
          keyframes: [
            { id: 'kf-al-0', timeMs: 0, value: baseA.x, easing: 'linear' },
            { id: 'kf-al-1', timeMs: 1000, value: baseA.x + 100, easing: 'linear' },
          ],
        },
      ],
    });

    const clipAutoOnce = createAnimationClip({
      id: 'clip-auto-once',
      name: 'Auto Once',
      pageId: 'component-master',
      durationMs: 1000,
      loop: false,
      autoplay: true,
      tracks: [
        {
          id: 'tr-ao',
          targetNodeId: nodeBId,
          property: 'y',
          keyframes: [
            { id: 'kf-ao-0', timeMs: 0, value: baseB.y, easing: 'linear' },
            { id: 'kf-ao-1', timeMs: 1000, value: baseB.y + 60, easing: 'linear' },
          ],
        },
      ],
    });

    const clipManual = createAnimationClip({
      id: 'clip-manual',
      name: 'Manual Triggered Only',
      pageId: 'component-master',
      durationMs: 800,
      loop: false,
      autoplay: false,
      tracks: [
        {
          id: 'tr-man',
          targetNodeId: nodeAId,
          property: 'opacity',
          keyframes: [
            { id: 'kf-man-0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'kf-man-1', timeMs: 800, value: 0.1, easing: 'linear' },
          ],
        },
      ],
    });

    const clips = [clipAutoLoop, clipAutoOnce, clipManual];
    const policy = resolveComponentClipsPlaybackPolicy(clips);
    expect(policy.map((p) => [p.clip.id, p.effectiveAutoplay, p.effectiveLoop])).toEqual([
      ['clip-auto-loop', true, true],
      ['clip-auto-once', true, false],
      ['clip-manual', false, false],
    ]);

    // Sampling past duration (1250ms):
    // - clipAutoLoop wraps to 250ms -> baseA.x + 25
    // - clipAutoOnce clamps at 1000ms -> baseB.y + 60
    // - clipManual is autoplay: false -> MUST NOT affect opacity (stays base 1.0)
    expect(resolveClipSampleTimeMs(1000, 1250, true)).toBe(250);
    expect(resolveClipSampleTimeMs(1000, 1250, false)).toBe(1000);

    const eval1250 = evaluateComponentDocumentAtTime(component.document, clips, 1250);
    expect(eval1250.nodes.find((n) => n.id === nodeAId)!.x).toBeCloseTo(baseA.x + 25, 2);
    expect(eval1250.nodes.find((n) => n.id === nodeBId)!.y).toBeCloseTo(baseB.y + 60, 2);
    expect(eval1250.nodes.find((n) => n.id === nodeAId)!.opacity).toBeCloseTo(1, 3);

    // Stored flags remain untouched
    expect(clipAutoLoop.autoplay).toBe(true);
    expect(clipAutoLoop.loop).toBe(true);
    expect(clipAutoOnce.autoplay).toBe(true);
    expect(clipAutoOnce.loop).toBe(false);
    expect(clipManual.autoplay).toBe(false);
    expect(clipManual.loop).toBe(false);

    // Verify in Live Preview CSS, payload, and SVG SMIL
    const compWithClips: ComponentDefinition = { ...component, animations: clips };
    const project = createInitialProject('Mixed Flags Project');
    const page = project.pages[0];
    const instance = createComponentInstance(compWithClips, 40, 40);
    const fullProject: FolioProject = {
      ...project,
      components: [compWithClips],
      pages: [{ ...page, document: { ...page.document, nodes: [instance] } }],
      animations: [],
    };
    const fullPage = fullProject.pages[0];

    // Project animations array remains untouched (no duplication from ComponentDefinition.animations)
    expect(fullProject.animations ?? []).toHaveLength(0);

    const css = compilePageAnimationsCss(fullProject, fullPage);
    expect(css).toContain('clip-auto-loop');
    expect(css).toContain('infinite');
    expect(css).toContain('clip-auto-once');
    expect(css).toContain('1 both');
    // Manual clip keyframes are compiled for class-triggered playback, NOT auto-bound without class
    const payload = buildLivePreviewAnimationPayload(fullProject, fullPage);
    const byOrig = new Map(payload.map((entry) => [entry.id.split('__').pop(), entry]));
    expect(byOrig.get('clip-auto-loop')?.autoplay).toBe(true);
    expect(byOrig.get('clip-auto-loop')?.loop).toBe(true);
    expect(byOrig.get('clip-auto-once')?.autoplay).toBe(true);
    expect(byOrig.get('clip-auto-once')?.loop).toBe(false);
    expect(byOrig.get('clip-manual')?.autoplay).toBe(false);
    expect(byOrig.get('clip-manual')?.loop).toBe(false);

    // Animated SVG SMIL embeds auto-loop (indefinite) and auto-once (1 freeze) and does NOT auto-embed manual opacity
    const svgSmil = serializeDocumentToSvgString(fullPage.document, fullProject.components, {
      embedAnimations: true,
    });
    expect(svgSmil).toContain('repeatCount="indefinite"');
    expect(svgSmil).toContain('repeatCount="1" fill="freeze"');
    expect(svgSmil).not.toContain('attributeName="opacity"');

    // Video/PNG frame evaluation at 1250ms matches evaluator parity (nodeA.x wrapped +25, nodeB.y clamped +60, opacity unchanged)
    const svgFrame1250 = serializeDocumentToSvgString(fullPage.document, fullProject.components, {
      animationTimeMs: 1250,
    });
    expect(svgFrame1250).toContain(`x="${baseA.x + 25}"`);
    expect(svgFrame1250).toContain(`cy="${baseB.y + 60 + baseB.height / 2}"`);

    // Legacy single-clip passive ambient component compatibility still works when 1 clip has autoplay: false and !nodeLogicEnabled
    const legacyPolicy = resolveComponentClipsPlaybackPolicy([clipManual], { hasLogicControl: false });
    expect(legacyPolicy[0]?.effectiveAutoplay).toBe(true);
    expect(legacyPolicy[0]?.effectiveLoop).toBe(true);

    // But if component has nodeLogicEnabled, even a single autoplay: false clip stays manual
    const logicSinglePolicy = resolveComponentClipsPlaybackPolicy([clipManual], { hasLogicControl: true });
    expect(logicSinglePolicy[0]?.effectiveAutoplay).toBe(false);
    expect(logicSinglePolicy[0]?.effectiveLoop).toBe(false);
  });

  it('isolates sibling instances, avoids clip ID collisions across different Components, and supports nested parent+child multi-clips across Canvas, Animation Workspace, Headless Logic, Live Preview, React TSX, and SVG Export', () => {
    // 1. Child Component with 2 clips (clip-shared + clip-child-manual)
    const childBuilt = makeTwoNodeComponent('comp-nested-child', 'Nested Child');
    const childBaseA = childBuilt.component.document.nodes[0];

    const childClipAuto = createAnimationClip({
      id: 'clip-shared',
      name: 'Child Shared Clip',
      pageId: 'component-master',
      durationMs: 800,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'tr-child-ax',
          targetNodeId: childBuilt.nodeAId,
          property: 'x',
          keyframes: [
            { id: 'kf-c-0', timeMs: 0, value: childBaseA.x, easing: 'linear' },
            { id: 'kf-c-1', timeMs: 800, value: childBaseA.x + 50, easing: 'linear' },
          ],
        },
      ],
    });
    const childClipManual = createAnimationClip({
      id: 'clip-child-manual',
      name: 'Child Manual Clip',
      pageId: 'component-master',
      durationMs: 600,
      loop: false,
      autoplay: false,
      tracks: [
        {
          id: 'tr-child-bop',
          targetNodeId: childBuilt.nodeBId,
          property: 'opacity',
          keyframes: [
            { id: 'kf-cm-0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'kf-cm-1', timeMs: 600, value: 0.25, easing: 'linear' },
          ],
        },
      ],
    });
    const childComp: ComponentDefinition = {
      ...childBuilt.component,
      animations: [childClipAuto, childClipManual],
    };

    // 2. Parent Component containing a parent shape AND a nested instance of childComp,
    //    plus 2 own clips (including the SAME clip ID 'clip-shared' + a logic-triggered clip 'clip-parent-pulse')
    const parentBg = {
      ...createFrameNode(0),
      id: 'parent-raw-bg',
      name: 'Parent Card',
      x: 0,
      y: 0,
      width: 240,
      height: 160,
    };
    const nestedChildInst = {
      ...createComponentInstance(childComp, 20, 20),
      id: 'nested-child-inst',
      name: 'Nested Child Instance',
    };
    const parentBuilt = buildComponentDefinitionFromNodes(
      [parentBg, nestedChildInst],
      [parentBg.id, nestedChildInst.id],
      'Parent Card Component',
    )!;
    const parentLocalBgId = parentBuilt.document.nodes[0].id;
    const parentLocalChildInstId = parentBuilt.document.nodes[1].id;

    const parentClipAuto = createAnimationClip({
      id: 'clip-shared',
      name: 'Parent Shared Clip',
      pageId: 'component-master',
      durationMs: 1200,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: 'tr-parent-op',
          targetNodeId: parentLocalBgId,
          property: 'opacity',
          keyframes: [
            { id: 'kf-p-0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'kf-p-1', timeMs: 1200, value: 0.5, easing: 'linear' },
          ],
        },
      ],
    });
    const parentClipTrigger = createAnimationClip({
      id: 'clip-parent-pulse',
      name: 'Parent Click Pulse',
      pageId: 'component-master',
      durationMs: 500,
      loop: false,
      autoplay: false,
      tracks: [
        {
          id: 'tr-parent-rot',
          targetNodeId: parentLocalBgId,
          property: 'rotation',
          keyframes: [
            { id: 'kf-pp-0', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'kf-pp-1', timeMs: 500, value: 30, easing: 'linear' },
          ],
        },
      ],
    });
    const parentComp: ComponentDefinition = {
      ...parentBuilt,
      id: 'comp-parent',
      nodeLogicEnabled: true,
      animations: [parentClipAuto, parentClipTrigger],
    };

    const parentLogicGraph: LogicGraph = {
      id: 'graph-parent-comp',
      name: 'Parent Interaction',
      scope: 'component',
      targetId: parentComp.id,
      variables: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      nodes: [
        {
          id: 'ev-click-bg',
          type: 'event.on-click',
          x: 40,
          y: 40,
          data: { targetNodeId: parentLocalBgId, mode: 'click' },
        },
        {
          id: 'act-play-pulse',
          type: 'action.play-animation',
          x: 260,
          y: 40,
          data: { clipId: 'clip-parent-pulse', action: 'play' },
        },
      ],
      connections: [
        {
          id: 'conn-1',
          sourceNodeId: 'ev-click-bg',
          sourcePortId: 'exec',
          targetNodeId: 'act-play-pulse',
          targetPortId: 'exec',
        },
      ],
    };

    // 3. Separate second Component with the SAME clip ID 'clip-shared'
    const otherBuilt = makeTwoNodeComponent('comp-other', 'Other Badge');
    const otherClip = createAnimationClip({
      id: 'clip-shared',
      name: 'Other Shared Clip',
      pageId: 'component-master',
      durationMs: 1000,
      loop: false,
      autoplay: true,
      tracks: [
        {
          id: 'tr-other-ax',
          targetNodeId: otherBuilt.nodeAId,
          property: 'x',
          keyframes: [
            { id: 'kf-o-0', timeMs: 0, value: 10, easing: 'linear' },
            { id: 'kf-o-1', timeMs: 1000, value: 70, easing: 'linear' },
          ],
        },
      ],
    });
    const otherComp: ComponentDefinition = {
      ...otherBuilt.component,
      animations: [otherClip],
    };

    // 4. Assemble project with TWO sibling instances of parentComp + ONE instance of otherComp
    const baseProj = createInitialProject('Full Parity Project');
    const page = baseProj.pages[0];
    const parentInst1 = { ...createComponentInstance(parentComp, 20, 20), id: 'inst-parent-1' };
    const parentInst2 = { ...createComponentInstance(parentComp, 300, 20), id: 'inst-parent-2' };
    const otherInst = { ...createComponentInstance(otherComp, 20, 220), id: 'inst-other-1' };

    const project: FolioProject = {
      ...baseProj,
      components: [childComp, parentComp, otherComp],
      logicGraphs: [parentLogicGraph],
      pages: [
        {
          ...page,
          document: {
            ...page.document,
            nodes: [parentInst1, parentInst2, otherInst],
          },
        },
      ],
      animations: [],
    };
    const activePage = project.pages[0];

    // Schema validation passes cleanly
    expect(validateProject(project).ok).toBe(true);

    // Animation Workspace buffer project preserves all component clips without duplicating into project.animations
    const bufferProject = createComponentCanvasBufferProject(parentComp, project.designTokens, project.assets);
    expect(bufferProject.animations?.map((c) => c.id)).toEqual(['clip-shared', 'clip-parent-pulse']);
    expect(project.animations ?? []).toHaveLength(0);

    // Component Canvas evaluation of parentComp at 600ms applies clip-shared (opacity 0.75) and leaves clip-parent-pulse idle (rot 0)
    const parentEval = evaluateComponentDocumentAtTime(parentComp.document, parentComp.animations, 600, {
      hasLogicControl: true,
    });
    expect(parentEval.nodes.find((n) => n.id === parentLocalBgId)!.opacity).toBeCloseTo(0.75, 2);
    expect(parentEval.nodes.find((n) => n.id === parentLocalBgId)!.rotation).toBe(0);

    // Page Motion Clip Index resolves ALL distinct scoped clips with ZERO ID collisions
    const pageIndex = resolvePageMotionClipIndex(project, activePage);
    const clipIds = pageIndex.allClips.map((c) => c.id);
    expect(new Set(clipIds).size).toBe(clipIds.length);
    // Parent 1 (2 clips) + Nested Child under Parent 1 (2 clips) + Parent 2 (2 clips) + Nested Child under Parent 2 (2 clips) + Other (1 clip) = 9 clips
    expect(clipIds).toEqual(
      expect.arrayContaining([
        'inst-parent-1__clip-shared',
        'inst-parent-1__clip-parent-pulse',
        `inst-parent-1__${parentLocalChildInstId}__clip-shared`,
        `inst-parent-1__${parentLocalChildInstId}__clip-child-manual`,
        'inst-parent-2__clip-shared',
        'inst-parent-2__clip-parent-pulse',
        `inst-parent-2__${parentLocalChildInstId}__clip-shared`,
        `inst-parent-2__${parentLocalChildInstId}__clip-child-manual`,
        'inst-other-1__clip-shared',
      ]),
    );
    expect(clipIds).toHaveLength(9);

    // Effective page duration considers only autoplay clips (max of 1200, 800, 1000 = 1200)
    expect(documentHasAnyAnimations(activePage.document.nodes, project.components, null)).toBe(true);
    expect(getEffectivePageAnimationDurationMs(project, activePage, null)).toBe(1200);

    // Headless Node Logic runtime + validator: clicking Parent Instance 1 plays ONLY inst-parent-1__clip-parent-pulse
    const validation = validateLogicGraphSemantics(parentLogicGraph, project);
    expect(validation.errors).toEqual([]);

    const runtime = createPrototypeRuntime(project, { pageId: activePage.id });
    runtime.mount();
    const clickTarget1 = `inst-parent-1__${parentLocalBgId}`;
    runtime.dispatchNodeEvent(clickTarget1, 'click');
    const played = runtime.getSnapshot().playedAnimations;
    expect(played).toContain('inst-parent-1__clip-parent-pulse');
    expect(played).not.toContain('inst-parent-2__clip-parent-pulse');

    // Live Preview CSS, HTML, Logic Config, and Animation Payload
    const previewCss = compilePageAnimationsCss(project, activePage);
    expect(previewCss).toContain('.folio-anim-play-inst-parent-1-clip-shared');
    expect(previewCss).toContain('.folio-anim-play-inst-parent-2-clip-shared');
    expect(previewCss).toContain(`.folio-anim-play-inst-parent-1-${parentLocalChildInstId}-clip-shared`);
    expect(previewCss).toContain('.folio-anim-play-inst-other-1-clip-shared');
    const previewHtml = buildLivePreviewHtml(project, { pageId: activePage.id });
    expect(previewHtml).toContain('inst-parent-1__clip-parent-pulse');
    expect(previewHtml).toContain('inst-parent-2__clip-parent-pulse');

    const logicConfig = compilePageLogicRuntimeConfig(project, activePage, [parentLogicGraph]);
    expect(logicConfig.animationClassById['inst-parent-1__clip-parent-pulse']).toBeDefined();
    expect(logicConfig.animationClassById[`inst-parent-1__${parentLocalChildInstId}__clip-shared`]).toBeDefined();

    // React TSX Export contains scoped CSS + clip runtime bindings for all instances & nested components
    const reactFiles = compileReactProjectFiles(project, activePage.id);
    const allReactContent = reactFiles.map((f) => f.content).join('\n');
    expect(allReactContent).toContain('folio-anim-play-inst-parent-1-clip-shared');
    expect(allReactContent).toContain('folio-anim-play-inst-parent-2-clip-shared');
    expect(allReactContent).toContain(`folio-anim-play-inst-parent-1-${parentLocalChildInstId}-clip-shared`);
    expect(allReactContent).toContain('folio-anim-play-inst-other-1-clip-shared');
    expect(allReactContent).toContain('inst-parent-1__clip-parent-pulse');

    // Animated SVG SMIL Export embeds BOTH parent autoplay clip AND nested child autoplay clip, AND otherComp autoplay clip
    const svgSmil = serializeDocumentToSvgString(activePage.document, project.components, {
      embedAnimations: true,
    });
    expect(svgSmil).toContain('attributeName="opacity"');
    expect(svgSmil).toContain('values="0 0;50 0"'); // nested child clip-shared x delta (0 -> +50)
    expect(svgSmil).toContain('values="10 0;70 0"'); // otherComp clip-shared x (normalized local x=0 -> 10..70)

    // Frame-evaluated SVG (Video/GIF/PNG pipeline) at 400ms evaluates parent opacity (0.833), nested child x (+25), and otherComp x (+24)
    const svgFrame400 = serializeDocumentToSvgString(activePage.document, project.components, {
      animationTimeMs: 400,
    });
    expect(svgFrame400).toContain(`x="${childBaseA.x + 25}"`);
    expect(svgFrame400).toContain('x="34"'); // otherComp: 10 + 60 * 0.4 = 34
  });

  it('maintains zero stale cache across Native Command Engine middle-keyframe edit, middle-node hierarchy change, Undo, Redo, document switch, and clearMorphPairCache()', () => {
    const project = createInitialProject('Cache Safety Project');
    const page = project.pages[0];
    const parentFrame = { ...createFrameNode(0), id: 'frame-root', x: 0, y: 0, width: 200, height: 200 };
    const midGroup = { ...createFrameNode(1), id: 'frame-mid', parentId: parentFrame.id, x: 20, y: 20, width: 120, height: 120 };
    const leaf = { ...createRectNode(2), id: 'rect-leaf', parentId: midGroup.id, x: 40, y: 40, width: 40, height: 40 };
    const passiveLeaf = { ...createRectNode(4), id: 'rect-passive-leaf', parentId: midGroup.id, x: 60, y: 60, width: 32, height: 32 };
    const morphCircle = { ...createEllipseNode(3), id: 'morph-shape', x: 240, y: 20, width: 80, height: 80 };

    const snap0 = extractMorphSnapshotFromNode(morphCircle)!;
    const snap1 = createMorphPresetSnapshot('star', 80, 80);

    const clip: AnimationClip = createAnimationClip({
      id: 'clip-cache-audit',
      name: 'Cache Audit',
      pageId: page.id,
      durationMs: 1000,
      loop: false,
      autoplay: true,
      tracks: [
        {
          id: 'tr-leaf-x',
          targetNodeId: leaf.id,
          property: 'x',
          keyframes: [
            { id: 'kf-0', timeMs: 0, value: 40, easing: 'linear' },
            { id: 'kf-mid', timeMs: 500, value: 100, easing: 'linear' },
            { id: 'kf-end', timeMs: 1000, value: 200, easing: 'linear' },
          ],
        },
        {
          id: 'tr-parent-x',
          targetNodeId: parentFrame.id,
          property: 'x',
          keyframes: [
            { id: 'kf-p0', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'kf-p1', timeMs: 1000, value: 100, easing: 'linear' },
          ],
        },
        {
          id: 'tr-morph',
          targetNodeId: morphCircle.id,
          property: 'pathMorph',
          keyframes: [
            { id: 'kf-m0', timeMs: 0, value: snap0, easing: 'linear' },
            { id: 'kf-m1', timeMs: 1000, value: snap1, easing: 'linear' },
          ],
        },
      ],
    });

    const seededProject: FolioProject = {
      ...project,
      pages: [
        {
          ...page,
          document: {
            ...page.document,
            nodes: [parentFrame, midGroup, leaf, passiveLeaf, morphCircle],
          },
        },
      ],
      animations: [clip],
    };

    const store = createCanonicalEditorStore(createEditorState(seededProject));
    const client = createMainCanvasCommandClient(store);
    const getProject = () => store.getSnapshot().editorState.project;

    // 1. Prime caches on initial immutable AST
    const clipBefore = getProject().animations![0];
    const docBefore = getProject().pages[0].document;
    const preparedBefore = getPreparedAnimationClip(clipBefore);
    const hierarchyBefore = getPreparedTransformHierarchy(docBefore.nodes);
    expect(evaluateClipAtTime(clipBefore, 500)[leaf.id]?.x).toBe(100);
    // Parent moves +50 at t=500 -> passive descendant leaf inherits +50 (60 + 50 = 110)
    const appliedBefore = applyAnimatedPosesToDocument(docBefore, evaluateClipAtTime(clipBefore, 500));
    expect(appliedBefore.nodes.find((n) => n.id === leaf.id)!.x).toBeCloseTo(100, 2);
    expect(appliedBefore.nodes.find((n) => n.id === passiveLeaf.id)!.x).toBeCloseTo(110, 2);

    // 2. Replace MIDDLE keyframe via Native Command Engine (kf-mid: 100 -> 160)
    const updatedClip: AnimationClip = {
      ...clipBefore,
      tracks: clipBefore.tracks.map((tr) =>
        tr.id === 'tr-leaf-x'
          ? {
              ...tr,
              keyframes: tr.keyframes.map((kf) => (kf.id === 'kf-mid' ? { ...kf, value: 160 } : kf)),
            }
          : tr,
      ),
    };
    const editRes = client.updateAnimationClip(updatedClip, 'Edit middle keyframe');
    expect(editRes.status).toBe('applied');

    const clipAfterEdit = getProject().animations![0];
    expect(getPreparedAnimationClip(clipAfterEdit)).not.toBe(preparedBefore);
    expect(evaluateClipAtTime(clipAfterEdit, 500)[leaf.id]?.x).toBe(160);

    // 3. Change MIDDLE-node hierarchy via Native Command Engine (detach midGroup from parentFrame)
    const detachedMid = { ...midGroup, parentId: undefined };
    const reparentRes = client.replaceNodes([midGroup.id], [detachedMid], 'Detach middle group from parent');
    expect(reparentRes.status).toBe('applied');

    const docAfterReparent = getProject().pages[0].document;
    expect(getPreparedTransformHierarchy(docAfterReparent.nodes)).not.toBe(hierarchyBefore);
    const appliedReparented = applyAnimatedPosesToDocument(
      docAfterReparent,
      evaluateClipAtTime(getProject().animations![0], 500),
    );
    // Detached from parentFrame, so passiveLeaf no longer inherits parentFrame's +50 translation (stays 60)
    expect(appliedReparented.nodes.find((n) => n.id === leaf.id)!.x).toBeCloseTo(160, 2);
    expect(appliedReparented.nodes.find((n) => n.id === passiveLeaf.id)!.x).toBeCloseTo(60, 2);

    // 4. Undo middle-node hierarchy change -> passiveLeaf inherits parentFrame +50 again (60 + 50 = 110)
    expect(client.undo().status).toBe('applied');
    const docAfterUndo1 = getProject().pages[0].document;
    const appliedUndo1 = applyAnimatedPosesToDocument(
      docAfterUndo1,
      evaluateClipAtTime(getProject().animations![0], 500),
    );
    expect(appliedUndo1.nodes.find((n) => n.id === passiveLeaf.id)!.x).toBeCloseTo(110, 2);
    expect(appliedUndo1.nodes.find((n) => n.id === leaf.id)!.x).toBeCloseTo(160, 2);

    // 5. Undo middle-keyframe edit -> leaf returns to original 100
    expect(client.undo().status).toBe('applied');
    expect(evaluateClipAtTime(getProject().animations![0], 500)[leaf.id]?.x).toBe(100);

    // 6. Redo both -> leaf returns to 160 and detached passiveLeaf returns to 60 cleanly
    expect(client.redo().status).toBe('applied');
    expect(evaluateClipAtTime(getProject().animations![0], 500)[leaf.id]?.x).toBe(160);
    expect(client.redo().status).toBe('applied');
    const appliedRedo2 = applyAnimatedPosesToDocument(
      getProject().pages[0].document,
      evaluateClipAtTime(getProject().animations![0], 500),
    );
    expect(appliedRedo2.nodes.find((n) => n.id === leaf.id)!.x).toBeCloseTo(160, 2);
    expect(appliedRedo2.nodes.find((n) => n.id === passiveLeaf.id)!.x).toBeCloseTo(60, 2);

    // 7. Document switch -> separate immutable nodes array produces independent hierarchy cache
    const otherDoc: FolioDocument = {
      ...docBefore,
      id: 'doc-switched',
      nodes: [leaf],
    };
    expect(getPreparedTransformHierarchy(otherDoc.nodes).nodeById.size).toBe(1);
    expect(getPreparedTransformHierarchy(docBefore.nodes).nodeById.size).toBe(5);

    // 8. clearMorphPairCache() advances morphCacheEpoch -> forces clean re-preparation without stale morph pairs
    const morphPrepared1 = getPreparedAnimationClip(clipBefore);
    clearMorphPairCache();
    const morphPrepared2 = getPreparedAnimationClip(clipBefore);
    expect(morphPrepared2).not.toBe(morphPrepared1);
    const morphPose = evaluateClipAtTime(clipBefore, 500)[morphCircle.id]?.pathMorphGeometry;
    expect(morphPose).toBeDefined();
    expect(morphPose!.points.length).toBeGreaterThanOrEqual(4);
  });
  it('scopes nested scroll container and trigger IDs independently for each Component Instance', () => {
    const container = {
      ...createFrameNode(0, 0, 640, 420, { name: 'Nested scroll container' }),
      id: 'master-scroll-container',
    };
    const trigger = {
      ...createFrameNode(0, 500, 600, 220, { name: 'Nested trigger' }),
      id: 'master-scroll-trigger',
      parentId: container.id,
    };
    const target = {
      ...createRectNode(0),
      id: 'master-scroll-target',
      parentId: trigger.id,
      x: 24,
      y: 24,
      width: 120,
      height: 80,
    };
    const built = buildComponentDefinitionFromNodes(
      [container, trigger, target],
      [container.id],
      'Scrollable Story Component',
      { id: 'component-scrollable-story' },
    )!;
    const clip: AnimationClip = {
      ...createAnimationClip({
        id: 'clip-nested-scroll',
        name: 'Nested scroller animation',
        pageId: 'component-master',
        durationMs: 1000,
        loop: false,
        autoplay: true,
        tracks: [{
          id: 'track-nested-scroll',
          targetNodeId: target.id,
          property: 'x',
          keyframes: [
            { id: 'key-nested-scroll-0', timeMs: 0, value: 120, easing: 'linear' },
            { id: 'key-nested-scroll-1', timeMs: 1000, value: 0, easing: 'linear' },
          ],
        }],
      }),
      scrollTrigger: {
        enabled: true,
        axis: 'vertical',
        triggerNodeId: trigger.id,
        scrollContainerNodeId: container.id,
        start: { triggerEdge: 'start', viewportEdge: 'end' },
        end: { triggerEdge: 'end', viewportEdge: 'start' },
      },
    };
    const component: ComponentDefinition = { ...built, animations: [clip] };
    const base = createInitialProject('Nested scroller instance isolation');
    const page = base.pages[0];
    const instanceA = createComponentInstance(component, 40, 40, 'instance-scroll-a');
    const instanceB = createComponentInstance(component, 720, 40, 'instance-scroll-b');
    const project: FolioProject = {
      ...base,
      components: [component],
      animations: [],
      pages: [{
        ...page,
        document: { ...page.document, nodes: [instanceA, instanceB] },
      }],
    };

    const index = resolvePageMotionClipIndex(project, project.pages[0]);
    const clipA = index.byScopedId.get('instance-scroll-a__clip-nested-scroll')?.clip;
    const clipB = index.byScopedId.get('instance-scroll-b__clip-nested-scroll')?.clip;
    expect(clipA?.scrollTrigger?.triggerNodeId).toBe('instance-scroll-a__master-scroll-trigger');
    expect(clipB?.scrollTrigger?.triggerNodeId).toBe('instance-scroll-b__master-scroll-trigger');
    expect(clipA?.scrollTrigger?.scrollContainerNodeId).toBe('instance-scroll-a__master-scroll-container');
    expect(clipB?.scrollTrigger?.scrollContainerNodeId).toBe('instance-scroll-b__master-scroll-container');
    expect(clipA?.tracks[0].targetNodeId).toBe('instance-scroll-a__master-scroll-target');
    expect(clipB?.tracks[0].targetNodeId).toBe('instance-scroll-b__master-scroll-target');
    expect(clipA?.scrollTrigger?.scrollContainerNodeId).not.toBe(clipB?.scrollTrigger?.scrollContainerNodeId);
  });

});
