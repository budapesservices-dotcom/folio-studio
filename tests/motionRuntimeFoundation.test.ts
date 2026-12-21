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
  createMorphPresetSnapshot,
  evaluateMorphSnapshotsToAnchors,
  extractMorphSnapshotFromNode,
} from '../src/core/document/pathMorph';
import {
  evaluateMotionPathAtProgress,
  evaluateMotionPathBindingAtTime,
} from '../src/core/document/pathStudio';
import { validateProject } from '../src/core/document/validation';
import type {
  AnimationClip,
  AnimationKeyframe,
  AnimationTrack,
  ComponentDefinition,
  FolioDocument,
  FolioProject,
  LogicGraph,
  MotionPathBinding,
} from '../src/core/document/types';
import {
  applyAnimatedPosesToDocument,
  buildLivePreviewAnimationPayload,
  buildLivePreviewMorphScript,
  compilePageAnimationsCss,
  composeMotionPoseLayers,
  createAnimationClip,
  createMotionRuntimeClock,
  evaluateClipAtTime,
  evaluateComponentDocumentAtTime,
  evaluateEasing,
  evaluateTrackAtTime,
  getPreparedAnimationClip,
  getPreparedTransformHierarchy,
  interpolateColor,
  prefersReducedMotion,
  resolveAnimationClipInContext,
  resolveComponentMasterMotionClips,
  resolvePageMotionClipIndex,
  sortKeyframes,
  type AnimatedNodePose,
  type MotionPoseLayer,
} from '../src/engines/animation';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { createPrototypeRuntime } from '../src/engines/prototype/runtime';
import { validateLogicGraphSemantics } from '../src/engines/prototype/validator';
import { compilePageLogicRuntimeConfig } from '../src/engines/prototype/parity';
import { resolveApplicableGraphsForPage } from '../src/engines/prototype/componentScope';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';

/**
 * Uncached reference evaluator matching the pre-Phase-1 algorithm (copy+sort + linear scan)
 * to prove bit-for-bit parity with the optimized WeakMap-cached evaluator.
 */
function referenceEvaluateNumericTrack(track: AnimationTrack, timeMs: number): number | string | undefined {
  if (track.keyframes.length === 0) return undefined;
  const sorted = sortKeyframes(track.keyframes);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  if (sorted.length === 1 || timeMs <= sorted[0].timeMs) {
    if (track.property === 'opacity' || track.property === 'shadowOpacity') return r3(clamp(Number(sorted[0].value), 0, 1));
    return sorted[0].value;
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    if (track.property === 'opacity' || track.property === 'shadowOpacity') return r3(clamp(Number(last.value), 0, 1));
    return last.value;
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (timeMs >= start.timeMs && timeMs <= end.timeMs) {
      const span = end.timeMs - start.timeMs;
      if (span <= 0) return end.value;
      const easedT = evaluateEasing(end.easing, (timeMs - start.timeMs) / span);
      if (track.property === 'fill' || track.property === 'stroke') {
        return interpolateColor(String(start.value), String(end.value), easedT);
      }
      const val = Number(start.value) + (Number(end.value) - Number(start.value)) * easedT;
      if (track.property === 'opacity' || track.property === 'shadowOpacity') return r3(clamp(val, 0, 1));
      if (track.property === 'scale') return r3(clamp(val, 0.05, 10));
      if (track.property === 'width' || track.property === 'height') return r2(clamp(val, 1, 20000));
      return r2(val);
    }
  }
  return last.value;
}

function createAnimatedComponentWithLogic(options: {
  componentId: string;
  componentName: string;
  shapeId: string;
  clipId: string;
  clipName: string;
  endXOffset: number;
  withLogicGraph?: boolean;
  graphId?: string;
}): { component: ComponentDefinition; logicGraph?: LogicGraph } {
  const rect = {
    ...createRectNode(0),
    id: options.shapeId,
    name: `${options.componentName} Body`,
    x: 10,
    y: 10,
    width: 80,
    height: 40,
  };
  const base = buildComponentDefinitionFromNodes([rect], [rect.id], options.componentName)!;
  const localShape = base.document.nodes[0];
  const clip = createAnimationClip({
    id: options.clipId,
    name: options.clipName,
    pageId: 'component-master',
    durationMs: 800,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: `tr-x-${options.componentId}`,
        targetNodeId: localShape.id,
        property: 'x',
        keyframes: [
          { id: `kf0-${options.componentId}`, timeMs: 0, value: localShape.x, easing: 'linear' },
          { id: `kf1-${options.componentId}`, timeMs: 800, value: localShape.x + options.endXOffset, easing: 'ease-out' },
        ],
      },
    ],
  });

  const component: ComponentDefinition = {
    ...base,
    id: options.componentId,
    nodeLogicEnabled: Boolean(options.withLogicGraph),
    animations: [clip],
  };

  if (!options.withLogicGraph) {
    return { component };
  }

  const logicGraph: LogicGraph = {
    id: options.graphId ?? `graph-${options.componentId}`,
    name: `${options.componentName} Logic`,
    scope: 'component',
    targetId: component.id,
    variables: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    nodes: [
      {
        id: `ev-click-${options.componentId}`,
        type: 'event.on-click',
        x: 40,
        y: 60,
        data: { targetNodeId: localShape.id, mode: 'click' },
      },
      {
        id: `act-play-${options.componentId}`,
        type: 'action.play-animation',
        x: 320,
        y: 60,
        data: { clipId: options.clipId },
      },
    ],
    connections: [
      {
        id: `conn-${options.componentId}`,
        sourceNodeId: `ev-click-${options.componentId}`,
        sourcePortId: 'exec',
        targetNodeId: `act-play-${options.componentId}`,
        targetPortId: 'exec',
      },
    ],
  };

  return { component, logicGraph };
}

describe('FOLIO Motion System — Phase 1: Unified Runtime Foundation', () => {
  it('maintains bit-for-bit evaluator parity across unsorted keyframes, multi-segment binary search, color, morph, motion path, and nested parent inheritance', () => {
    const project = createInitialProject('Evaluator Parity');
    const parentFrame = {
      ...createFrameNode(0),
      id: 'frame-parent',
      x: 100,
      y: 100,
      width: 240,
      height: 180,
      rotation: 0,
      opacity: 1,
    };
    const childCircle = {
      ...createEllipseNode(1),
      id: 'child-orb',
      parentId: parentFrame.id,
      x: 140,
      y: 130,
      width: 80,
      height: 80,
      rotation: 0,
      opacity: 1,
    };
    const pathWalker = {
      ...createRectNode(2),
      id: 'path-walker',
      x: 50,
      y: 50,
      width: 40,
      height: 40,
      rotation: 0,
      opacity: 1,
    };
    const staticRect = {
      ...createRectNode(3),
      id: 'static-untouched',
      x: 500,
      y: 300,
      width: 100,
      height: 60,
    };

    const doc: FolioDocument = {
      ...project.pages[0].document,
      nodes: [parentFrame, childCircle, pathWalker, staticRect],
    };

    // 10 keyframes (> 6 threshold -> exercises binary search) with intentionally unsorted order
    const unsortedKfs: AnimationKeyframe[] = [
      { id: 'k0', timeMs: 0, value: 100, easing: 'linear' },
      { id: 'k5', timeMs: 1000, value: 260, easing: 'ease-in-out' },
      { id: 'k2', timeMs: 400, value: 150, easing: 'ease-out' },
      { id: 'k1', timeMs: 200, value: 120, easing: 'ease-in' },
      { id: 'k7', timeMs: 1400, value: 310, easing: 'ease-out' },
      { id: 'k3', timeMs: 600, value: 190, easing: 'linear' },
      { id: 'k4', timeMs: 800, value: 225, easing: 'ease-in-out' },
      { id: 'k6', timeMs: 1200, value: 280, easing: 'ease-in' },
      { id: 'k9', timeMs: 2000, value: 400, easing: 'ease-out' },
      { id: 'k8', timeMs: 1700, value: 360, easing: 'linear' },
    ];

    const s0 = extractMorphSnapshotFromNode(childCircle)!;
    const s1 = createMorphPresetSnapshot('star', childCircle.width, childCircle.height);
    const s2 = createMorphPresetSnapshot('triangle', childCircle.width, childCircle.height);

    const motionPath: MotionPathBinding = {
      id: 'mp-walker',
      targetNodeId: pathWalker.id,
      autoOrient: true,
      reverse: false,
      startPct: 0,
      endPct: 100,
      offsetPx: 0,
      constantSpeed: true,
      loopMode: 'none',
      points: [
        { id: 'p0', x: 70, y: 70, pointType: 'corner' },
        { id: 'p1', x: 220, y: 120, pointType: 'smooth', handleIn: { x: 160, y: 80 }, handleOut: { x: 280, y: 160 } },
        { id: 'p2', x: 340, y: 90, pointType: 'corner' },
      ],
      closed: false,
    };

    const clip = createAnimationClip({
      id: 'clip-parity',
      name: 'Parity Clip',
      pageId: project.pages[0].id,
      durationMs: 2000,
      loop: false,
      autoplay: true,
      tracks: [
        { id: 'tr-px', targetNodeId: parentFrame.id, property: 'x', keyframes: unsortedKfs },
        {
          id: 'tr-prot',
          targetNodeId: parentFrame.id,
          property: 'rotation',
          keyframes: [
            { id: 'r0', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'r1', timeMs: 2000, value: 90, easing: 'ease-in-out' },
          ],
        },
        {
          id: 'tr-pop',
          targetNodeId: parentFrame.id,
          property: 'opacity',
          keyframes: [
            { id: 'o0', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'o1', timeMs: 2000, value: 0.4, easing: 'ease-out' },
          ],
        },
        {
          id: 'tr-fill',
          targetNodeId: childCircle.id,
          property: 'fill',
          keyframes: [
            { id: 'f0', timeMs: 0, value: '#FF0000', easing: 'linear' },
            { id: 'f1', timeMs: 2000, value: '#0000FF', easing: 'linear' },
          ],
        },
        {
          id: 'tr-morph',
          targetNodeId: childCircle.id,
          property: 'pathMorph',
          keyframes: [
            { id: 'm0', timeMs: 0, value: s0, easing: 'linear' },
            { id: 'm1', timeMs: 1000, value: s1, easing: 'ease-in-out' },
            { id: 'm2', timeMs: 2000, value: s2, easing: 'ease-out' },
          ],
        },
      ],
      motionPaths: [motionPath],
    });

    const sampleTimes = [0, 100, 200, 350, 600, 999, 1000, 1250, 1700, 2000];
    for (const t of sampleTimes) {
      // Track parity against uncached reference
      for (const tr of clip.tracks) {
        if (tr.property === 'pathMorph') continue;
        expect(evaluateTrackAtTime(tr, t)).toEqual(referenceEvaluateNumericTrack(tr, t));
      }

      const poses = evaluateClipAtTime(clip, t);
      expect(poses[parentFrame.id].x).toBe(referenceEvaluateNumericTrack(clip.tracks[0], t));
      expect(poses[childCircle.id].fill).toBe(referenceEvaluateNumericTrack(clip.tracks[3], t));

      // Verify Morph geometry matches direct uncached evaluateMorphSnapshotsToAnchors
      if (t === 500 || t === 1250) {
        const expectedT = t < 1000
          ? evaluateEasing('ease-in-out', t / 1000)
          : evaluateEasing('ease-out', (t - 1000) / 1000);
        const refGeom = evaluateMorphSnapshotsToAnchors(
          t < 1000 ? s0 : s1,
          t < 1000 ? s1 : s2,
          expectedT,
          undefined,
          `${childCircle.id}-pt`,
        );
        expect(poses[childCircle.id].pathMorphGeometry).toEqual(refGeom);
      }

      // Verify Motion Path sample matches direct evaluation
      const timedMp = evaluateMotionPathBindingAtTime(motionPath, t, evaluateEasing);
      const mpSample = evaluateMotionPathAtProgress(timedMp, (t / 2000) * 100)!;
      expect(poses[pathWalker.id].motionPathCenterX).toBeCloseTo(mpSample.x, 1);
      expect(poses[pathWalker.id].motionPathCenterY).toBeCloseTo(mpSample.y, 1);
      expect(poses[pathWalker.id].motionPathAutoOrient).toBe(true);

      // Apply poses: static node preserves exact reference identity (untouched static subtree optimization)
      const applied = applyAnimatedPosesToDocument(doc, poses);
      expect(applied.nodes[3]).toBe(staticRect);
      // Child inherits parent rotation & opacity
      if (t > 0) {
        expect(applied.nodes[1].opacity).toBeLessThan(1);
        expect(applied.nodes[1].rotation).toBeGreaterThan(0);
      }
      // Canonical document is never mutated
      expect(doc.nodes[0].x).toBe(100);
      expect(doc.nodes[1].type).toBe('ellipse');
    }
  });

  it('invalidates prepared clip & transform hierarchy caches immediately on edits and Undo/Redo', () => {
    const project = createInitialProject('Cache Invalidation & Undo/Redo');
    const parent = { ...createFrameNode(0), id: 'p-1', x: 20, y: 20, width: 200, height: 140 };
    const child = { ...createRectNode(1), id: 'c-1', parentId: 'p-1', x: 50, y: 50, width: 60, height: 40 };
    project.pages[0].document.nodes = [parent, child];

    const clipV1 = createAnimationClip({
      id: 'clip-cache-1',
      name: 'Slide',
      pageId: project.pages[0].id,
      durationMs: 1000,
      loop: false,
      autoplay: true,
      tracks: [
        {
          id: 'tr-x',
          targetNodeId: 'p-1',
          property: 'x',
          keyframes: [
            { id: 'k0', timeMs: 0, value: 20, easing: 'linear' },
            { id: 'k1', timeMs: 1000, value: 120, easing: 'linear' },
          ],
        },
      ],
    });
    project.animations = [clipV1];

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    // Prime WeakMap caches
    const snap1 = store.getSnapshot().editorState.project;
    const preparedBefore = getPreparedAnimationClip(snap1.animations![0]);
    const hierarchyBefore = getPreparedTransformHierarchy(snap1.pages[0].document.nodes);
    const docAt500V1 = applyAnimatedPosesToDocument(
      snap1.pages[0].document,
      evaluateClipAtTime(snap1.animations![0], 500),
    );
    expect(docAt500V1.nodes[0].x).toBe(70);
    expect(docAt500V1.nodes[1].x).toBe(100); // inherited +50px delta

    // Edit clip via Native Command Engine -> end X changes from 120 to 320
    const clipV2: AnimationClip = {
      ...snap1.animations![0],
      updatedAt: new Date(Date.now() + 5000).toISOString(),
      tracks: [
        {
          ...snap1.animations![0].tracks[0],
          keyframes: [
            { id: 'k0', timeMs: 0, value: 20, easing: 'linear' },
            { id: 'k1', timeMs: 1000, value: 320, easing: 'linear' },
          ],
        },
      ],
    };
    expect(client.updateAnimationClip(clipV2, 'Move keyframe end X').status).toBe('applied');

    const snap2 = store.getSnapshot().editorState.project;
    expect(getPreparedAnimationClip(snap2.animations![0])).not.toBe(preparedBefore);
    const docAt500V2 = applyAnimatedPosesToDocument(
      snap2.pages[0].document,
      evaluateClipAtTime(snap2.animations![0], 500),
    );
    expect(docAt500V2.nodes[0].x).toBe(170);
    expect(docAt500V2.nodes[1].x).toBe(200); // inherited +150px delta

    // Undo restores exact original pose (no stale cache!)
    client.undo();
    const snapUndo = store.getSnapshot().editorState.project;
    const docAt500Undo = applyAnimatedPosesToDocument(
      snapUndo.pages[0].document,
      evaluateClipAtTime(snapUndo.animations![0], 500),
    );
    expect(docAt500Undo.nodes[0].x).toBe(70);
    expect(docAt500Undo.nodes[1].x).toBe(100);

    // Redo restores updated pose
    client.redo();
    const snapRedo = store.getSnapshot().editorState.project;
    const docAt500Redo = applyAnimatedPosesToDocument(
      snapRedo.pages[0].document,
      evaluateClipAtTime(snapRedo.animations![0], 500),
    );
    expect(docAt500Redo.nodes[0].x).toBe(170);

    // Document edit (reparenting child out of parent) invalidates hierarchy cache
    expect(client.replaceNode({ ...snapRedo.pages[0].document.nodes[1], parentId: undefined }, 'Unparent child').status).toBe('applied');
    const snapUnparent = store.getSnapshot().editorState.project;
    expect(getPreparedTransformHierarchy(snapUnparent.pages[0].document.nodes)).not.toBe(hierarchyBefore);
    const docUnparent = applyAnimatedPosesToDocument(
      snapUnparent.pages[0].document,
      evaluateClipAtTime(snapUnparent.animations![0], 500),
    );
    expect(docUnparent.nodes[0].x).toBe(170);
    expect(docUnparent.nodes[1].x).toBe(50); // no longer inherits parent delta
  });

  it('stops runtime clock cleanly on dispose, pauses when hidden, clamps delta, and respects prefers-reduced-motion', () => {
    let nextRafId = 1;
    const pendingRafs = new Map<number, (ts: number) => void>();
    let visibility: DocumentVisibilityState = 'visible';
    const visListeners = new Set<() => void>();
    const ticks: number[] = [];

    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      host: {
        requestFrame: (cb) => {
          const id = nextRafId++;
          pendingRafs.set(id, cb);
          return id;
        },
        cancelFrame: (id) => {
          pendingRafs.delete(id);
        },
        getVisibilityState: () => visibility,
        subscribeVisibilityChange: (listener) => {
          visListeners.add(listener);
          return () => visListeners.delete(listener);
        },
      },
      onTick: (dt) => {
        ticks.push(dt);
        return true;
      },
    });

    const flushFrame = (ts: number) => {
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) cb(ts);
    };

    clock.start();
    expect(clock.isRunning()).toBe(true);
    expect(pendingRafs.size).toBe(1);

    // First frame establishes timestamp baseline
    flushFrame(1000);
    expect(ticks).toEqual([]);

    // Normal 16ms frame
    flushFrame(1016);
    expect(ticks).toEqual([16]);

    // Huge 900ms hitch is clamped to 100ms
    flushFrame(1916);
    expect(ticks).toEqual([16, 100]);

    // Tab hidden cancels pending rAF and stops ticking
    visibility = 'hidden';
    for (const listener of visListeners) listener();
    expect(pendingRafs.size).toBe(0);

    // Tab visible resumes cleanly without huge jump
    visibility = 'visible';
    for (const listener of visListeners) listener();
    expect(pendingRafs.size).toBe(1);
    flushFrame(5000);
    flushFrame(5020);
    expect(ticks).toEqual([16, 100, 20]);

    // Dispose stops playback, cancels rAF, and unsubscribes visibility listener (zero leaks!)
    clock.dispose();
    expect(clock.isDisposed()).toBe(true);
    expect(clock.isRunning()).toBe(false);
    expect(pendingRafs.size).toBe(0);
    expect(visListeners.size).toBe(0);

    // Safe headless check for prefersReducedMotion
    expect(typeof prefersReducedMotion()).toBe('boolean');
  });

  it('isolates identical clip IDs across two different Components and across sibling instances with 1:1 parity in Validator, Headless Runtime, Live Preview, and React TSX', () => {
    const project = createInitialProject('Component Clip Isolation');
    const sharedClipId = 'clip-shared';

    const compA = createAnimatedComponentWithLogic({
      componentId: 'comp-alpha',
      componentName: 'Alpha Card',
      shapeId: 'alpha-box',
      clipId: sharedClipId,
      clipName: 'Alpha Slide',
      endXOffset: 50,
      withLogicGraph: true,
      graphId: 'graph-alpha',
    });
    const compB = createAnimatedComponentWithLogic({
      componentId: 'comp-beta',
      componentName: 'Beta Pill',
      shapeId: 'beta-box',
      clipId: sharedClipId,
      clipName: 'Beta Slide',
      endXOffset: 120,
      withLogicGraph: true,
      graphId: 'graph-beta',
    });

    const instA1 = createComponentInstance(compA.component, 40, 40, 'inst-a1');
    const instA2 = createComponentInstance(compA.component, 200, 40, 'inst-a2');
    const instB1 = createComponentInstance(compB.component, 360, 40, 'inst-b1');

    project.components = [compA.component, compB.component];
    project.pages[0].document.nodes = [instA1, instA2, instB1];
    project.logicGraphs = [compA.logicGraph!, compB.logicGraph!];
    // Component animations MUST stay owned by ComponentDefinition.animations, NOT copied into project.animations
    expect(project.animations ?? []).toHaveLength(0);

    // 1. Validator accepts BOTH component-scoped graphs (resolves each component's own clip!)
    const valA = validateLogicGraphSemantics(compA.logicGraph!, project);
    const valB = validateLogicGraphSemantics(compB.logicGraph!, project);
    expect(valA.errors).toEqual([]);
    expect(valB.errors).toEqual([]);

    // 2. Switching component master scope isolates clips strictly
    const masterA = resolveComponentMasterMotionClips(project, compA.component.id);
    const masterB = resolveComponentMasterMotionClips(project, compB.component.id);
    expect(masterA.byId.get(sharedClipId)?.clip.name).toBe('Alpha Slide');
    expect(masterB.byId.get(sharedClipId)?.clip.name).toBe('Beta Slide');

    // 3. Page clip index exposes 3 distinct scoped clips without collision
    const page = project.pages[0];
    const pageIndex = resolvePageMotionClipIndex(project, page);
    expect(pageIndex.componentInstanceClips.map((c) => c.scopedClipId)).toEqual([
      'inst-a1__clip-shared',
      'inst-a2__clip-shared',
      'inst-b1__clip-shared',
    ]);
    expect(pageIndex.byScopedId.get('inst-a1__clip-shared')?.owner.componentId).toBe('comp-alpha');
    expect(pageIndex.byScopedId.get('inst-b1__clip-shared')?.owner.componentId).toBe('comp-beta');
    expect(project.animations ?? []).toHaveLength(0);

    // 4. Headless Prototype Runtime: clicking inst-a1 child plays ONLY inst-a1__clip-shared
    const runtime = createPrototypeRuntime(project, { pageId: page.id });
    runtime.mount();
    const alphaChildLocalId = compA.component.document.nodes[0].id;
    const betaChildLocalId = compB.component.document.nodes[0].id;

    runtime.dispatchNodeEvent(`inst-a1__${alphaChildLocalId}`, 'click');
    expect(runtime.getSnapshot().playedAnimations).toEqual(['inst-a1__clip-shared']);

    runtime.dispatchNodeEvent(`inst-b1__${betaChildLocalId}`, 'click');
    expect(runtime.getSnapshot().playedAnimations).toEqual([
      'inst-a1__clip-shared',
      'inst-b1__clip-shared',
    ]);

    runtime.dispatchNodeEvent(`inst-a2__${alphaChildLocalId}`, 'click');
    expect(runtime.getSnapshot().playedAnimations).toEqual([
      'inst-a1__clip-shared',
      'inst-b1__clip-shared',
      'inst-a2__clip-shared',
    ]);
    expect(runtime.getSnapshot().warnings).toEqual([]);

    // 5. Headless Component Master simulation ALSO resolves component's own clip cleanly
    const compRuntime = createPrototypeRuntime(project, { componentId: compA.component.id });
    compRuntime.mount();
    compRuntime.dispatchNodeEvent(alphaChildLocalId, 'click');
    expect(compRuntime.getSnapshot().playedAnimations).toEqual([sharedClipId]);

    // 6. Live Preview payload, CSS @keyframes, and HTML include ALL 3 isolated animation classes
    const descriptors = buildLivePreviewAnimationPayload(project, page);
    expect(descriptors.map((d) => d.id)).toEqual([
      'inst-a1__clip-shared',
      'inst-a2__clip-shared',
      'inst-b1__clip-shared',
    ]);
    const parityConfig = compilePageLogicRuntimeConfig(
      project,
      page,
      resolveApplicableGraphsForPage(project, page).graphs,
    );
    expect(parityConfig.animationClassById['inst-a1__clip-shared']).toBe('folio-anim-play-inst-a1-clip-shared');
    expect(parityConfig.animationClassById['inst-a2__clip-shared']).toBe('folio-anim-play-inst-a2-clip-shared');
    expect(parityConfig.animationClassById['inst-b1__clip-shared']).toBe('folio-anim-play-inst-b1-clip-shared');

    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain('.folio-anim-play-inst-a1-clip-shared');
    expect(css).toContain('.folio-anim-play-inst-a2-clip-shared');
    expect(css).toContain('.folio-anim-play-inst-b1-clip-shared');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain('"inst-a1__clip-shared":"folio-anim-play-inst-a1-clip-shared"');
    expect(html).toContain('"inst-b1__clip-shared":"folio-anim-play-inst-b1-clip-shared"');

    // 7. React TSX Export preserves all 3 isolated component clip classes in logicAnimationClassById
    const reactFiles = compileReactProjectFiles(project, page.id);
    const pageTsx = reactFiles.find((f) => f.path.endsWith('.tsx') && f.content.includes('logicAnimationClassById'));
    expect(pageTsx).toBeDefined();
    expect(pageTsx!.content).toContain('"inst-a1__clip-shared":"folio-anim-play-inst-a1-clip-shared"');
    expect(pageTsx!.content).toContain('"inst-a2__clip-shared":"folio-anim-play-inst-a2-clip-shared"');
    expect(pageTsx!.content).toContain('"inst-b1__clip-shared":"folio-anim-play-inst-b1-clip-shared"');
  });

  it('allows page-scoped Logic Graphs to trigger component instance animations via Pipeline Origin and rejects missing/cross-component clip refs', () => {
    const project = createInitialProject('Page Logic + Component Clip Validation');
    const compA = createAnimatedComponentWithLogic({
      componentId: 'comp-a',
      componentName: 'Comp A',
      shapeId: 'shape-a',
      clipId: 'clip-only-a',
      clipName: 'Only A',
      endXOffset: 40,
      withLogicGraph: false,
    });
    const compB = createAnimatedComponentWithLogic({
      componentId: 'comp-b',
      componentName: 'Comp B',
      shapeId: 'shape-b',
      clipId: 'clip-only-b',
      clipName: 'Only B',
      endXOffset: 90,
      withLogicGraph: false,
    });

    const instA = createComponentInstance(compA.component, 60, 60, 'inst-a');
    project.components = [compA.component, compB.component];
    project.pages[0].document.nodes = [instA];

    // Page graph triggers inst-a's component animation via Pipeline Origin (no manual clip copy!)
    const pageGraph: LogicGraph = {
      id: 'graph-page-pipeline',
      name: 'Page Pipeline Anim',
      scope: 'page',
      targetId: project.pages[0].id,
      variables: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      nodes: [
        {
          id: 'ev-click-inst',
          type: 'event.on-click',
          x: 40,
          y: 40,
          data: { targetNodeId: instA.id, mode: 'click' },
        },
        {
          id: 'act-play-pipeline',
          type: 'action.play-animation',
          x: 320,
          y: 40,
          data: { targetMode: 'pipeline', clipId: '' },
        },
      ],
      connections: [
        {
          id: 'c1',
          sourceNodeId: 'ev-click-inst',
          sourcePortId: 'exec',
          targetNodeId: 'act-play-pipeline',
          targetPortId: 'exec',
        },
      ],
    };

    // Invalid component graph: Comp A tries to reference Comp B's private clip!
    const crossCompBadGraph: LogicGraph = {
      id: 'graph-bad-cross-comp',
      name: 'Cross Component Leak',
      scope: 'component',
      targetId: compA.component.id,
      variables: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      nodes: [
        {
          id: 'act-bad',
          type: 'action.play-animation',
          x: 100,
          y: 40,
          data: { clipId: 'clip-only-b' },
        },
      ],
      connections: [],
    };

    // Invalid page graph: missing clip ID
    const missingClipPageGraph: LogicGraph = {
      id: 'graph-bad-missing',
      name: 'Missing Clip',
      scope: 'page',
      targetId: project.pages[0].id,
      variables: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      nodes: [
        {
          id: 'act-missing',
          type: 'action.play-animation',
          x: 100,
          y: 40,
          data: { clipId: 'clip-does-not-exist' },
        },
      ],
      connections: [],
    };

    project.logicGraphs = [pageGraph];

    // Pipeline origin page graph validates cleanly & runs in Headless + Parity
    const pageVal = validateLogicGraphSemantics(pageGraph, project);
    expect(pageVal.errors).toEqual([]);

    const rt = createPrototypeRuntime(project, { pageId: project.pages[0].id });
    rt.mount();
    rt.dispatchNodeEvent(instA.id, 'click');
    expect(rt.getSnapshot().playedAnimations).toEqual(['inst-a__clip-only-a']);

    const parity = compilePageLogicRuntimeConfig(
      project,
      project.pages[0],
      resolveApplicableGraphsForPage(project, project.pages[0]).graphs,
    );
    expect(parity.nodeMeta[instA.id].animationIds).toEqual(['inst-a__clip-only-a']);

    // Cross-component & missing references MUST fail validation loudly
    const crossVal = validateLogicGraphSemantics(crossCompBadGraph, project);
    expect(crossVal.errors.some((e) => e.code === 'MISSING_ANIMATION_CLIP')).toBe(true);

    const missingVal = validateLogicGraphSemantics(missingClipPageGraph, project);
    expect(missingVal.errors.some((e) => e.code === 'MISSING_ANIMATION_CLIP')).toBe(true);

    // Direct resolver check confirms cross-component isolation
    expect(
      resolveAnimationClipInContext(project, 'clip-only-b', {
        scope: 'component',
        componentId: compA.component.id,
      }).resolved,
    ).toBeNull();
  });

  it('resolves, validates, executes, and exports nested Component animations (outer -> inner)', () => {
    const project = createInitialProject('Nested Component Animation');
    const inner = createAnimatedComponentWithLogic({
      componentId: 'comp-inner',
      componentName: 'Inner Spinner',
      shapeId: 'inner-dot',
      clipId: 'clip-spin',
      clipName: 'Inner Spin',
      endXOffset: 32,
      withLogicGraph: true,
      graphId: 'graph-inner',
    });

    const outerBg = { ...createFrameNode(0), id: 'outer-bg', x: 0, y: 0, width: 200, height: 140 };
    const nestedInnerInst = createComponentInstance(inner.component, 20, 20, 'nested-inner');
    const outerBase = buildComponentDefinitionFromNodes(
      [outerBg, nestedInnerInst],
      [outerBg.id, nestedInnerInst.id],
      'Outer Card',
    )!;
    const outerComp: ComponentDefinition = {
      ...outerBase,
      id: 'comp-outer',
      nodeLogicEnabled: true,
    };

    const pageOuterInst = createComponentInstance(outerComp, 100, 100, 'inst-outer');
    project.components = [inner.component, outerComp];
    project.pages[0].document.nodes = [pageOuterInst];
    project.logicGraphs = [inner.logicGraph!];

    const page = project.pages[0];
    const nestedLocalId = outerComp.document.nodes.find((n) => n.type === 'component-instance')!.id;
    const expectedScopedClipId = `inst-outer__${nestedLocalId}__clip-spin`;

    // 1. Page clip index resolves nested instance animation
    const idx = resolvePageMotionClipIndex(project, page);
    expect(idx.byScopedId.has(expectedScopedClipId)).toBe(true);
    expect(idx.byInstanceId.get('inst-outer')?.some((c) => c.scopedClipId === expectedScopedClipId)).toBe(true);

    // 2. Headless Runtime triggers nested component's own animation on click
    const rt = createPrototypeRuntime(project, { pageId: page.id });
    rt.mount();
    const innerShapeLocalId = inner.component.document.nodes[0].id;
    rt.dispatchNodeEvent(`inst-outer__${nestedLocalId}__${innerShapeLocalId}`, 'click');
    expect(rt.getSnapshot().playedAnimations).toEqual([expectedScopedClipId]);

    // 3. CSS, Live Preview HTML, and React TSX export all include the nested scoped animation
    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain(`data-folio-id="inst-outer__${nestedLocalId}__${innerShapeLocalId}"`);

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain(expectedScopedClipId);

    const reactFiles = compileReactProjectFiles(project, page.id);
    const hasNestedAnimInReact = reactFiles.some((f) => f.content.includes(expectedScopedClipId));
    expect(hasNestedAnimInReact).toBe(true);
  });

  it('composes multi-layer MotionPoseLayers with override and additive blending (Phase 2+ foundation)', () => {
    const baseLayer: MotionPoseLayer = {
      id: 'base-clip',
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      poses: {
        hero: { x: 100, y: 50, rotation: 10, scale: 1, opacity: 0.8 },
      },
    };
    const crossfadeLayer: MotionPoseLayer = {
      id: 'state-blend',
      source: 'state-machine',
      blendMode: 'override',
      weight: 0.5,
      poses: {
        hero: { x: 200, y: 150, opacity: 1 },
      },
    };
    const springAdditiveLayer: MotionPoseLayer = {
      id: 'spring-secondary',
      source: 'spring-physics',
      blendMode: 'additive',
      weight: 0.5,
      poses: {
        hero: { x: 20, rotation: 12, scale: 1.2 },
      },
    };

    const composed = composeMotionPoseLayers([baseLayer, crossfadeLayer, springAdditiveLayer]);
    // Default source priorities: Timeline (100) -> Spring (400) -> State Machine (500).
    // Spring first adds 10 to x, then State Machine crossfades 110 -> 200 at 0.5 = 155.
    expect(composed.hero.x).toBe(155);
    // y is only authored by Timeline and State Machine: lerp(50 -> 150, 0.5) = 100.
    expect(composed.hero.y).toBe(100);
    // Spring adds 12 * 0.5 after the Timeline base rotation.
    expect(composed.hero.rotation).toBe(16);
    // Spring additive scale: 1 + (1.2 - 1) * 0.5 = 1.1.
    expect(composed.hero.scale).toBe(1.1);
    // State Machine crossfades opacity after the Timeline base: lerp(0.8 -> 1.0, 0.5) = 0.9.
    expect(composed.hero.opacity).toBe(0.9);
  });

  it('coordinates prioritized override and additive layers across transforms, opacity, fill, and stroke', () => {
    const baseNode = {
      ...createRectNode(0),
      id: 'layered-hero',
      x: 100,
      y: 40,
      opacity: 1,
      style: { fill: '#2563EB', stroke: 'transparent', strokeWidth: 2, radius: 8 },
    };
    const lowPriority: MotionPoseLayer = {
      id: 'layer-low',
      source: 'state-machine',
      blendMode: 'override',
      weight: 0.5,
      priority: 0,
      poses: { [baseNode.id]: { x: 100, opacity: 1, fill: '#2563EB', stroke: '#000000' } },
    };
    const highPriority: MotionPoseLayer = {
      id: 'layer-high',
      source: 'state-machine',
      blendMode: 'override',
      weight: 0.5,
      priority: 10,
      poses: { [baseNode.id]: { x: 300, opacity: 0.2, fill: '#FF0000', stroke: '#FFFFFF' } },
    };
    const additive: MotionPoseLayer = {
      id: 'layer-additive',
      source: 'state-machine',
      blendMode: 'additive',
      coordinateSpace: 'delta',
      weight: 0.5,
      priority: 20,
      poses: { [baseNode.id]: { x: 20, opacity: 0.2, fill: '#00FF00' } },
    };

    const composed = composeMotionPoseLayers(
      [additive, highPriority, lowPriority],
      { baseNodesById: new Map([[baseNode.id, baseNode]]) },
    );

    // Explicit priorities win over input order: 100 -> 300 at 50% -> +20 at 50%.
    expect(composed[baseNode.id].x).toBe(210);
    expect(composed[baseNode.id].opacity).toBe(0.7);
    // Color channels blend from the AST base and through each override layer.
    expect(composed[baseNode.id].fill).toBe(interpolateColor('#2563EB', '#FF0000', 0.5));
    expect(composed[baseNode.id].stroke).toBe(interpolateColor(interpolateColor('transparent', '#000000', 0.5), '#FFFFFF', 0.5));
    // Additive layers remain numeric-only even if a malformed incoming pose carries a fill.
    expect(composed[baseNode.id].fill).not.toBe('#00FF00');
  });

  it('preserves full legacy .flop v2 project compatibility and morph/component round-trip', () => {
    const project = createInitialProject('Legacy Flop Roundtrip');
    const circle = { ...createEllipseNode(0), id: 'legacy-orb', x: 40, y: 40, width: 80, height: 80 };
    project.pages[0].document.nodes = [circle];

    const s0 = extractMorphSnapshotFromNode(circle)!;
    const s1 = createMorphPresetSnapshot('rounded-rect', circle.width, circle.height);
    project.animations = [
      createAnimationClip({
        id: 'legacy-clip-1',
        name: 'Legacy Morph',
        pageId: project.pages[0].id,
        durationMs: 1000,
        loop: true,
        autoplay: true,
        tracks: [
          {
            id: 'legacy-tr-morph',
            targetNodeId: circle.id,
            property: 'pathMorph',
            keyframes: [
              { id: 'lk0', timeMs: 0, value: s0, easing: 'linear' },
              { id: 'lk1', timeMs: 1000, value: s1, easing: 'ease-in-out' },
            ],
          },
        ],
      }),
    ];

    const serialized = JSON.stringify(project);
    const parsed = JSON.parse(serialized) as FolioProject;
    const validation = validateProject(parsed);
    expect(validation.ok).toBe(true);

    const poses: Record<string, AnimatedNodePose> = evaluateClipAtTime(parsed.animations![0], 500);
    expect(poses[circle.id]?.pathMorphGeometry?.points.length).toBeGreaterThanOrEqual(4);

    const morphScript = buildLivePreviewMorphScript(parsed, parsed.pages[0]);
    expect(morphScript).toContain('prefers-reduced-motion: reduce');
    expect(morphScript).toContain(`"nodeId":"${circle.id}"`);

    // Component document evaluation still wraps cleanly
    const comp = createAnimatedComponentWithLogic({
      componentId: 'legacy-comp',
      componentName: 'Legacy Comp',
      shapeId: 'legacy-comp-rect',
      clipId: 'legacy-comp-clip',
      clipName: 'Legacy Comp Clip',
      endXOffset: 40,
    }).component;
    const evaluatedCompDoc = evaluateComponentDocumentAtTime(comp.document, comp.animations, 400);
    expect(evaluatedCompDoc.nodes[0].x).toBeGreaterThan(comp.document.nodes[0].x);
  });
});
