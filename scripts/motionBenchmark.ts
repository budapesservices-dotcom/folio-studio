import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createRectNode,
} from '../src/core/document/factory';
import { buildComponentDefinitionFromNodes } from '../src/core/document/components';
import {
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
} from '../src/core/document/pathMorph';
import type {
  AnimationClip,
  AnimationKeyframe,
  AnimationTrack,
  ComponentDefinition,
  DesignNode,
  FolioDocument,
  MotionPathBinding,
} from '../src/core/document/types';
import {
  applyAnimatedPosesToDocument,
  createAnimationClip,
  evaluateClipAtTime,
  evaluateComponentDocumentAtTime,
} from '../src/engines/animation/evaluator';

export interface MotionScenarioMetrics {
  name: string;
  nodeCount: number;
  trackCount: number;
  keyframesPerTrack: number;
  frames: number;
  evaluateTotalMs: number;
  evaluateAvgMs: number;
  applyTotalMs: number;
  applyAvgMs: number;
  fullFrameTotalMs: number;
  fullFrameAvgMs: number;
  theoreticalFps: number;
  checksum: number;
}

export interface MotionBenchmarkReport {
  timestamp: string;
  nodeVersion: string;
  scenarios: MotionScenarioMetrics[];
}

function buildHierarchicalDocument(nodeCount: number, depthLevels: number): FolioDocument {
  const project = createInitialProject('Motion Benchmark');
  const doc = project.pages[0].document;
  const nodes: DesignNode[] = [];

  const rootCount = Math.max(2, Math.min(8, Math.floor(nodeCount / 10)));
  const parentIdsByLevel: string[][] = Array.from({ length: Math.max(1, depthLevels) }, () => []);

  let index = 0;
  for (let level = 0; level < Math.max(1, depthLevels) && index < nodeCount; level += 1) {
    const countForLevel =
      level === 0
        ? rootCount
        : level === depthLevels - 1
          ? nodeCount - index
          : Math.max(rootCount, Math.floor((nodeCount - index) / (depthLevels - level)));

    for (let i = 0; i < countForLevel && index < nodeCount; i += 1) {
      const parentPool = level > 0 ? parentIdsByLevel[level - 1] : [];
      const parentId = parentPool.length > 0 ? parentPool[i % parentPool.length] : undefined;
      const isContainer = level < depthLevels - 1;
      const baseNode = isContainer ? createFrameNode(index) : createRectNode(index);
      const node: DesignNode = {
        ...baseNode,
        id: `bench-node-${index}`,
        name: `Node ${index}`,
        x: (index % 16) * 48,
        y: Math.floor(index / 16) * 44,
        width: isContainer ? 220 : 64,
        height: isContainer ? 160 : 48,
        rotation: (index % 7) * 5,
        opacity: 0.95,
        ...(parentId ? { parentId } : {}),
      };
      nodes.push(node);
      parentIdsByLevel[level].push(node.id);
      index += 1;
    }
  }

  return {
    ...doc,
    nodes,
  };
}

function buildKeyframes(
  trackIndex: number,
  keyframeCount: number,
  durationMs: number,
  startVal: number,
  delta: number,
): AnimationKeyframe[] {
  const kfs: AnimationKeyframe[] = [];
  for (let k = 0; k < keyframeCount; k += 1) {
    const ratio = keyframeCount <= 1 ? 0 : k / (keyframeCount - 1);
    const wave = Math.sin(ratio * Math.PI * 2 + trackIndex * 0.37);
    kfs.push({
      id: `kf-${trackIndex}-${k}`,
      timeMs: Math.round(ratio * durationMs),
      value: Math.round((startVal + delta * (0.5 + 0.5 * wave)) * 100) / 100,
      easing: k % 3 === 0 ? 'ease-in-out' : k % 3 === 1 ? 'ease-out' : 'linear',
    });
  }
  // Intentionally shuffle slightly out of order in every 4th track to test sort caching parity
  if (trackIndex % 4 === 0 && kfs.length >= 4) {
    const tmp = kfs[1];
    kfs[1] = kfs[2];
    kfs[2] = tmp;
  }
  return kfs;
}

function buildStandardClip(
  doc: FolioDocument,
  animatedNodeRatio: number,
  keyframesPerTrack: number,
  durationMs = 2400,
): AnimationClip {
  const tracks: AnimationTrack[] = [];
  const animatedCount = Math.max(1, Math.floor(doc.nodes.length * animatedNodeRatio));
  const props: Array<'x' | 'y' | 'rotation' | 'opacity' | 'width'> = [
    'x',
    'y',
    'rotation',
    'opacity',
    'width',
  ];

  let trackIdx = 0;
  for (let i = 0; i < animatedCount; i += 1) {
    const node = doc.nodes[i];
    // Animate 3 properties per selected node (container rotation + leaf movement)
    const propCount = i < 4 ? 3 : 2;
    for (let p = 0; p < propCount; p += 1) {
      const property = props[(i + p) % props.length];
      const base =
        property === 'x'
          ? node.x
          : property === 'y'
            ? node.y
            : property === 'rotation'
              ? node.rotation
              : property === 'opacity'
                ? node.opacity
                : node.width;
      const delta =
        property === 'opacity' ? -0.45 : property === 'rotation' ? 90 : 80;
      tracks.push({
        id: `tr-${trackIdx}`,
        targetNodeId: node.id,
        property,
        keyframes: buildKeyframes(trackIdx, keyframesPerTrack, durationMs, base, delta),
      });
      trackIdx += 1;
    }
  }

  return createAnimationClip({
    id: `clip-bench-${doc.nodes.length}-${tracks.length}`,
    name: 'Benchmark Clip',
    pageId: 'page-1',
    durationMs,
    loop: true,
    autoplay: true,
    tracks,
  });
}

function buildMorphAndMotionPathScenario(): {
  doc: FolioDocument;
  clip: AnimationClip;
} {
  const project = createInitialProject('Morph & Path Benchmark');
  const nodes: DesignNode[] = [];
  const tracks: AnimationTrack[] = [];
  const motionPaths: MotionPathBinding[] = [];
  const durationMs = 2000;

  for (let i = 0; i < 30; i += 1) {
    const circle = {
      ...createEllipseNode(i),
      id: `morph-node-${i}`,
      name: `Morph ${i}`,
      x: (i % 6) * 140,
      y: Math.floor(i / 6) * 140,
      width: 96,
      height: 96,
    };
    nodes.push(circle);

    const s0 = extractMorphSnapshotFromNode(circle)!;
    const s1 = createMorphPresetSnapshot('rounded-rect', circle.width, circle.height);
    const s2 = createMorphPresetSnapshot('star', circle.width, circle.height);
    const s3 = createMorphPresetSnapshot('triangle', circle.width, circle.height);

    tracks.push({
      id: `tr-morph-${i}`,
      targetNodeId: circle.id,
      property: 'pathMorph',
      keyframes: [
        { id: `mk-${i}-0`, timeMs: 0, value: s0, easing: 'linear' },
        { id: `mk-${i}-1`, timeMs: 650, value: s1, easing: 'ease-in-out' },
        { id: `mk-${i}-2`, timeMs: 1350, value: s2, easing: 'ease-out' },
        { id: `mk-${i}-3`, timeMs: 2000, value: s3, easing: 'ease-in-out' },
      ],
    });

    if (i % 2 === 0) {
      motionPaths.push({
        id: `mp-${i}`,
        targetNodeId: circle.id,
        autoOrient: true,
        reverse: false,
        startPct: 0,
        endPct: 100,
        offsetPx: 0,
        constantSpeed: true,
        loopMode: 'none',
        points: [
          { id: `p-${i}-0`, x: circle.x + 48, y: circle.y + 48, handleOut: { x: circle.x + 120, y: circle.y - 20 }, pointType: 'smooth' },
          { id: `p-${i}-1`, x: circle.x + 180, y: circle.y + 90, handleIn: { x: circle.x + 110, y: circle.y + 130 }, handleOut: { x: circle.x + 250, y: circle.y + 50 }, pointType: 'smooth' },
          { id: `p-${i}-2`, x: circle.x + 260, y: circle.y + 20, handleIn: { x: circle.x + 220, y: circle.y + 10 }, pointType: 'smooth' },
        ],
        closed: false,
      });
    }
  }

  const doc: FolioDocument = {
    ...project.pages[0].document,
    nodes,
  };
  const clip = createAnimationClip({
    id: 'clip-morph-path-bench',
    name: 'Morph + Motion Path',
    pageId: 'page-1',
    durationMs,
    loop: true,
    autoplay: true,
    tracks,
    motionPaths,
  });

  return { doc, clip };
}

function buildAnimatedComponentsScenario(): ComponentDefinition[] {
  const components: ComponentDefinition[] = [];
  for (let c = 0; c < 20; c += 1) {
    const frame = {
      ...createFrameNode(c * 4),
      id: `comp-frame-${c}`,
      x: 0,
      y: 0,
      width: 140,
      height: 100,
    };
    const dot = {
      ...createEllipseNode(c * 4 + 1),
      id: `comp-dot-${c}`,
      parentId: frame.id,
      x: 20,
      y: 20,
      width: 48,
      height: 48,
    };
    const badge = {
      ...createRectNode(c * 4 + 2),
      id: `comp-badge-${c}`,
      parentId: frame.id,
      x: 74,
      y: 24,
      width: 44,
      height: 44,
    };
    const base = buildComponentDefinitionFromNodes(
      [frame, dot, badge],
      [frame.id, dot.id, badge.id],
      `Animated Component ${c}`,
    )!;
    const [localFrame, localDot, localBadge] = base.document.nodes;
    const clip = createAnimationClip({
      id: `comp-clip-${c}`,
      name: `Comp Motion ${c}`,
      pageId: 'component-master',
      durationMs: 1200,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: `ctr-${c}-1`,
          targetNodeId: localFrame.id,
          property: 'rotation',
          keyframes: buildKeyframes(c * 3, 8, 1200, 0, 25),
        },
        {
          id: `ctr-${c}-2`,
          targetNodeId: localDot.id,
          property: 'x',
          keyframes: buildKeyframes(c * 3 + 1, 8, 1200, localDot.x, 42),
        },
        {
          id: `ctr-${c}-3`,
          targetNodeId: localBadge.id,
          property: 'opacity',
          keyframes: buildKeyframes(c * 3 + 2, 8, 1200, 0.9, -0.5),
        },
      ],
    });
    components.push({
      ...base,
      animations: [clip],
    });
  }
  return components;
}

function buildMultiClipAnimatedComponentsScenario(): ComponentDefinition[] {
  return buildAnimatedComponentsScenario().map((comp, c) => {
    const [localFrame, localDot, localBadge] = comp.document.nodes;
    const primaryClip = comp.animations![0];
    const secondaryClip = createAnimationClip({
      id: `comp-clip-secondary-${c}`,
      name: `Comp Overlay ${c}`,
      pageId: 'component-master',
      durationMs: 900,
      loop: true,
      autoplay: true,
      tracks: [
        {
          id: `ctr-sec-${c}-1`,
          targetNodeId: localDot.id,
          property: 'y',
          keyframes: buildKeyframes(c * 3 + 101, 6, 900, localDot.y, 28),
        },
        {
          id: `ctr-sec-${c}-2`,
          targetNodeId: localBadge.id,
          property: 'rotation',
          keyframes: buildKeyframes(c * 3 + 102, 6, 900, 0, 45),
        },
        {
          id: `ctr-sec-${c}-3`,
          targetNodeId: localFrame.id,
          property: 'opacity',
          keyframes: buildKeyframes(c * 3 + 103, 6, 900, 1, -0.2),
        },
      ],
    });
    return {
      ...comp,
      animations: [primaryClip, secondaryClip],
    };
  });
}

function runClipScenario(
  name: string,
  doc: FolioDocument,
  clip: AnimationClip,
  frames: number,
  keyframesPerTrack: number,
): MotionScenarioMetrics {
  const times = Array.from({ length: frames }, (_, i) =>
    Math.round((i / Math.max(1, frames - 1)) * clip.durationMs),
  );

  // Warm up JIT (5 frames)
  for (let w = 0; w < 5; w += 1) {
    const poses = evaluateClipAtTime(clip, times[w % times.length]);
    applyAnimatedPosesToDocument(doc, poses);
  }

  let checksum = 0;

  // 1. Evaluate only
  const evalStart = performance.now();
  const cachedPoses = new Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const poses = evaluateClipAtTime(clip, times[i]);
    cachedPoses[i] = poses;
    for (const key in poses) {
      const p = poses[key];
      checksum += (p.x ?? 0) + (p.y ?? 0) + (p.rotation ?? 0) + (p.opacity ?? 0) + (p.pathMorphGeometry?.points.length ?? 0);
    }
  }
  const evaluateTotalMs = performance.now() - evalStart;

  // 2. Apply only
  const applyStart = performance.now();
  for (let i = 0; i < frames; i += 1) {
    const outDoc = applyAnimatedPosesToDocument(doc, cachedPoses[i]);
    const sample = outDoc.nodes[i % outDoc.nodes.length];
    checksum += sample.x + sample.y + sample.rotation + sample.opacity;
  }
  const applyTotalMs = performance.now() - applyStart;

  // 3. Full frame (evaluate + apply)
  const fullStart = performance.now();
  for (let i = 0; i < frames; i += 1) {
    const poses = evaluateClipAtTime(clip, times[i]);
    const outDoc = applyAnimatedPosesToDocument(doc, poses);
    const sample = outDoc.nodes[(i * 7) % outDoc.nodes.length];
    checksum += sample.x + sample.y + sample.rotation;
  }
  const fullFrameTotalMs = performance.now() - fullStart;

  const fullFrameAvgMs = fullFrameTotalMs / frames;
  return {
    name,
    nodeCount: doc.nodes.length,
    trackCount: clip.tracks.length,
    keyframesPerTrack,
    frames,
    evaluateTotalMs: round3(evaluateTotalMs),
    evaluateAvgMs: round3(evaluateTotalMs / frames),
    applyTotalMs: round3(applyTotalMs),
    applyAvgMs: round3(applyTotalMs / frames),
    fullFrameTotalMs: round3(fullFrameTotalMs),
    fullFrameAvgMs: round3(fullFrameAvgMs),
    theoreticalFps: fullFrameAvgMs > 0 ? Math.round(1000 / fullFrameAvgMs) : 99999,
    checksum: Math.round(checksum * 100) / 100,
  };
}

function runComponentsScenario(
  components: readonly ComponentDefinition[],
  frames: number,
  name = 'Component Instances (20x)',
  includeMultiClipChannels = false,
): MotionScenarioMetrics {
  // Warm up
  for (let w = 0; w < 3; w += 1) {
    for (const comp of components) {
      evaluateComponentDocumentAtTime(comp.document, comp.animations, w * 16);
    }
  }

  let checksum = 0;
  const start = performance.now();
  for (let i = 0; i < frames; i += 1) {
    const t = i * 16;
    for (const comp of components) {
      const evaluated = evaluateComponentDocumentAtTime(comp.document, comp.animations, t);
      const first = evaluated.nodes[0];
      if (first) {
        checksum += first.x + first.y + first.rotation;
        if (includeMultiClipChannels) {
          checksum += first.opacity + (evaluated.nodes[1]?.y ?? 0) + (evaluated.nodes[2]?.rotation ?? 0);
        }
      }
    }
  }
  const fullFrameTotalMs = performance.now() - start;
  const fullFrameAvgMs = fullFrameTotalMs / frames;
  const totalNodes = components.reduce((acc, c) => acc + c.document.nodes.length, 0);
  const totalTracks = components.reduce(
    (acc, c) => acc + (c.animations ?? []).reduce((sum, clip) => sum + clip.tracks.length, 0),
    0,
  );

  return {
    name,
    nodeCount: totalNodes,
    trackCount: totalTracks,
    keyframesPerTrack: 8,
    frames,
    evaluateTotalMs: round3(fullFrameTotalMs),
    evaluateAvgMs: round3(fullFrameAvgMs),
    applyTotalMs: 0,
    applyAvgMs: 0,
    fullFrameTotalMs: round3(fullFrameTotalMs),
    fullFrameAvgMs: round3(fullFrameAvgMs),
    theoreticalFps: fullFrameAvgMs > 0 ? Math.round(1000 / fullFrameAvgMs) : 99999,
    checksum: Math.round(checksum * 100) / 100,
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function runMotionBenchmark(): MotionBenchmarkReport {
  const smallDoc = buildHierarchicalDocument(20, 2);
  const smallClip = buildStandardClip(smallDoc, 0.4, 4);

  const mediumDoc = buildHierarchicalDocument(120, 3);
  const mediumClip = buildStandardClip(mediumDoc, 0.35, 12);

  const largeDoc = buildHierarchicalDocument(500, 4);
  const largeClip = buildStandardClip(largeDoc, 0.25, 24);

  const morphScenario = buildMorphAndMotionPathScenario();
  const components = buildAnimatedComponentsScenario();
  const multiClipComponents = buildMultiClipAnimatedComponentsScenario();

  const scenarios: MotionScenarioMetrics[] = [
    runClipScenario('Small (20 nodes, 4 kf)', smallDoc, smallClip, 180, 4),
    runClipScenario('Medium (120 nodes, 12 kf)', mediumDoc, mediumClip, 180, 12),
    runClipScenario('Large (500 nodes, 24 kf)', largeDoc, largeClip, 180, 24),
    runClipScenario('Morph + MotionPath (30 shapes)', morphScenario.doc, morphScenario.clip, 120, 4),
    runComponentsScenario(components, 120, 'Component Instances (20x, 1 clip)'),
    runComponentsScenario(multiClipComponents, 120, 'Component Multi-Clip (20x, 2 clips)', true),
  ];

  const runtimeProcess = (globalThis as { process?: { version?: string } }).process;
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: runtimeProcess?.version ?? 'unknown',
    scenarios,
  };
}

export function formatMotionBenchmarkReport(report: MotionBenchmarkReport): string {
  const lines: string[] = [
    `FOLIO Motion Runtime Benchmark (${report.timestamp}, Node ${report.nodeVersion})`,
    '='.repeat(106),
    'Scenario                          | Nodes | Tracks | Frames | Eval/f (ms) | Apply/f (ms) | Full/f (ms) | Checksum',
    '-'.repeat(106),
  ];
  for (const s of report.scenarios) {
    lines.push(
      `${s.name.padEnd(33)} | ${String(s.nodeCount).padStart(5)} | ${String(s.trackCount).padStart(6)} | ${String(s.frames).padStart(6)} | ${s.evaluateAvgMs.toFixed(3).padStart(11)} | ${s.applyAvgMs.toFixed(3).padStart(12)} | ${s.fullFrameAvgMs.toFixed(3).padStart(11)} | ${s.checksum.toFixed(2)}`,
    );
  }
  lines.push('='.repeat(106));
  return lines.join('\n');
}
