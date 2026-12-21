import { render } from 'preact';
import type { PathNode } from '../../src/core/document/types';
import { createDefaultDesignTokens } from '../../src/core/document/tokens';
import { Canvas } from '../../src/engines/canvas/Canvas';
import { createFrameNode } from '../../src/core/document/factory';
import {
  createPathPointsSvgSerializationScratch,
  serializePathPointsToSvgD,
  serializePathPointsToSvgDCompactWithScratch,
  serializePathPointsToSvgDWithScratch,
  type PathPointsSvgSerializationScratch,
} from '../../src/core/document/vector';
import { evaluateDocumentWithRigsAtTime } from '../../src/engines/animation';
import {
  createPathSkinningBenchmarkPoseInput,
  createPathSkinningBenchmarkScene,
} from '../../scripts/pathSkinningBenchmark';

interface CanvasScaleSnapshot {
  readonly pathCount: number;
  readonly renderedPathCount: number;
  readonly mainGeometryPathCount: number;
  readonly frameClippedPathCount: number;
  readonly totalAnchors: number;
  readonly changedAnchorCount: number;
  readonly firstPathD: string;
  readonly lastPathD: string;
  readonly firstPathFill: string;
  readonly bounds: { readonly width: number; readonly height: number };
  readonly evaluationMs: number;
  readonly renderMs: number;
  readonly renderEvaluationMs: number;
  readonly rigValid: boolean;
  readonly diagnostics: readonly unknown[];
  readonly sourceUnchanged: boolean;
}

declare global {
  interface Window {
    __FOLIO_PATH_SKINNING_CANVAS_SCALE__?: {
      getSnapshot: () => CanvasScaleSnapshot;
      setPose: (frame: number) => CanvasScaleSnapshot;
      benchmarkSerializer: () => {
        readonly transientAvgMs: number;
        readonly transientP95Ms: number;
        readonly reusableAvgMs: number;
        readonly reusableP95Ms: number;
        readonly transientChecksum: number;
        readonly reusableChecksum: number;
        readonly transientOutputLength: number;
        readonly reusableOutputLength: number;
      };
      benchmarkCompactSerializer: () => {
        readonly legacyAvgMs: number;
        readonly legacyP95Ms: number;
        readonly compactAvgMs: number;
        readonly compactP95Ms: number;
        readonly legacyOutputLength: number;
        readonly compactOutputLength: number;
        readonly geometryMatches: boolean;
      };
    };
  }
}

const PATH_COUNT = 48;
const ANCHORS_PER_PATH = 512;
const scene = createPathSkinningBenchmarkScene(PATH_COUNT, ANCHORS_PER_PATH, 'Canvas Scale');
const clippingFrame = createFrameNode(
  0,
  0,
  scene.document.width,
  scene.document.height,
  { name: 'Path Skinning Clip Frame' },
);
const sceneDocument = {
  ...scene.document,
  nodes: [
    clippingFrame,
    ...scene.document.nodes.map((node) => ({ ...node, parentId: clippingFrame.id })),
  ],
};
const pathNodeCount = sceneDocument.nodes.filter((node) => node.type === 'path').length;
const sourceGeometry = JSON.stringify(sceneDocument.nodes);
const rootElement = document.getElementById('canvas-root');
if (!rootElement) throw new Error('Canvas scale fixture root was not found.');
const root: HTMLElement = rootElement;
let latestSnapshot: CanvasScaleSnapshot | null = null;
let latestPathNodes: PathNode[] = [];
const serializerScratchByNodeId = new Map<string, PathPointsSvgSerializationScratch>();
const compactSerializerScratchByNodeId = new Map<string, PathPointsSvgSerializationScratch>();

function evaluateAndRender(frame: number): CanvasScaleSnapshot {
  const started = performance.now();
  const evaluationStarted = performance.now();
  const result = evaluateDocumentWithRigsAtTime(
    sceneDocument,
    undefined,
    frame * (1000 / 60),
    createPathSkinningBenchmarkPoseInput(
      scene.rigId,
      scene.rootBoneId,
      scene.childBoneId,
      frame,
    ),
  );

  const evaluationMs = performance.now() - evaluationStarted;
  const renderStarted = performance.now();
  render(
    <Canvas
      document={result.document}
      components={[]}
      assets={[]}
      designTokens={createDefaultDesignTokens()}
      selectedNodeIds={[]}
      toolId="select"
      zoom={1}
      pan={{ x: 0, y: 0 }}
      rendererMode="svg-dom"
      onLayerDrop={() => {}}
    />,
    root,
  );

  const renderMs = performance.now() - renderStarted;
  const elapsed = performance.now() - started;
  const firstPath = root.querySelector<SVGPathElement>(
    '.artboard [data-node-id="skin-path-0"] path[fill]',
  );
  const lastPath = root.querySelector<SVGPathElement>(
    '.artboard [data-node-id="skin-path-47"] path[fill]',
  );
  const allPaths = root.querySelectorAll<SVGPathElement>(
    '.artboard [data-node-id^="skin-path-"] path[fill]',
  );
  const mainGeometryPaths = root.querySelectorAll<SVGPathElement>(
    '.artboard [data-node-id^="skin-path-"] [data-folio-path-main-geometry="true"]',
  );
  const frameClippedNodes = root.querySelectorAll<SVGGElement>(
    '.artboard g[clip-path] [data-node-id^="skin-path-"]',
  );
  if (!firstPath || !lastPath) {
    throw new Error('Canvas did not render the first and last skinned PathNodes.');
  }

  let changedAnchorCount = 0;
  for (const sourceNode of sceneDocument.nodes) {
    if (sourceNode.type !== 'path') continue;
    const evaluated = result.document.nodes.find(
      (candidate): candidate is PathNode =>
        candidate.id === sourceNode.id && candidate.type === 'path',
    );
    if (!evaluated) continue;
    for (let index = 0; index < sourceNode.points.length; index += 1) {
      const before = sourceNode.points[index];
      const after = evaluated.points[index];
      if (
        after &&
        (Math.abs(before.x - after.x) > 0.01 || Math.abs(before.y - after.y) > 0.01)
      ) {
        changedAnchorCount += 1;
      }
    }
  }

  const bbox = firstPath.getBBox();
  latestPathNodes = result.document.nodes.filter(
    (node): node is PathNode => node.type === 'path' && node.id.startsWith('skin-path-'),
  );
  latestSnapshot = {
    pathCount: pathNodeCount,
    renderedPathCount: allPaths.length,
    mainGeometryPathCount: mainGeometryPaths.length,
    frameClippedPathCount: frameClippedNodes.length,
    totalAnchors: scene.totalAnchors,
    changedAnchorCount,
    firstPathD: firstPath.getAttribute('d') ?? '',
    lastPathD: lastPath.getAttribute('d') ?? '',
    firstPathFill: firstPath.getAttribute('fill') ?? '',
    bounds: { width: bbox.width, height: bbox.height },
    evaluationMs: Number(evaluationMs.toFixed(3)),
    renderMs: Number(renderMs.toFixed(3)),
    renderEvaluationMs: Number(elapsed.toFixed(3)),
    rigValid: result.rigs.results.some((rig) => rig.rigId === scene.rigId && rig.valid),
    diagnostics: result.pathSkinningDiagnostics ?? [],
    sourceUnchanged: JSON.stringify(sceneDocument.nodes) === sourceGeometry,
  };
  return latestSnapshot;
}

evaluateAndRender(0);


function benchmarkPathSerializer() {
  if (latestPathNodes.length !== PATH_COUNT) {
    throw new Error('Path serializer benchmark requires all skinned PathNodes.');
  }

  for (const node of latestPathNodes) {
    if (!serializerScratchByNodeId.has(node.id)) {
      serializerScratchByNodeId.set(node.id, createPathPointsSvgSerializationScratch());
    }
  }

  const run = (reuseScratch: boolean) => {
    const started = performance.now();
    let checksum = 0;
    let outputLength = 0;
    let firstOutput = '';
    let lastOutput = '';
    for (let index = 0; index < latestPathNodes.length; index += 1) {
      const node = latestPathNodes[index];
      const d = reuseScratch
        ? serializePathPointsToSvgDWithScratch(
            node.points,
            node.closed,
            node.subpaths,
            serializerScratchByNodeId.get(node.id)!,
          )
        : serializePathPointsToSvgD(node.points, node.closed, node.subpaths);
      if (index === 0) firstOutput = d;
      if (index === latestPathNodes.length - 1) lastOutput = d;
      outputLength += d.length;
      for (let charIndex = 0; charIndex < d.length; charIndex += 97) {
        checksum = (Math.imul(checksum, 31) + d.charCodeAt(charIndex)) >>> 0;
      }
    }
    return {
      elapsedMs: performance.now() - started,
      checksum,
      outputLength,
      firstOutput,
      lastOutput,
    };
  };

  for (let warmup = 0; warmup < 3; warmup += 1) {
    run(false);
    run(true);
  }

  const transientSamples: number[] = [];
  const reusableSamples: number[] = [];
  let transientResult = run(false);
  let reusableResult = run(true);
  for (let sample = 0; sample < 12; sample += 1) {
    const reverseOrder = sample % 2 === 1;
    const first = run(reverseOrder);
    const second = run(!reverseOrder);
    if (reverseOrder) {
      reusableSamples.push(first.elapsedMs);
      transientSamples.push(second.elapsedMs);
      reusableResult = first;
      transientResult = second;
    } else {
      transientSamples.push(first.elapsedMs);
      reusableSamples.push(second.elapsedMs);
      transientResult = first;
      reusableResult = second;
    }
  }

  const summarize = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return {
      average: values.reduce((sum, value) => sum + value, 0) / values.length,
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    };
  };
  const transient = summarize(transientSamples);
  const reusable = summarize(reusableSamples);

  return {
    transientAvgMs: Number(transient.average.toFixed(3)),
    transientP95Ms: Number(transient.p95.toFixed(3)),
    reusableAvgMs: Number(reusable.average.toFixed(3)),
    reusableP95Ms: Number(reusable.p95.toFixed(3)),
    transientChecksum: transientResult.checksum,
    reusableChecksum: reusableResult.checksum,
    transientOutputLength: transientResult.outputLength,
    reusableOutputLength: reusableResult.outputLength,
    firstOutputMatches: transientResult.firstOutput === reusableResult.firstOutput,
    lastOutputMatches: transientResult.lastOutput === reusableResult.lastOutput,
  };
}

function benchmarkCompactPathSerializer() {
  if (latestPathNodes.length !== PATH_COUNT) {
    throw new Error('Compact path serializer benchmark requires all skinned PathNodes.');
  }

  for (const node of latestPathNodes) {
    if (!serializerScratchByNodeId.has(node.id)) {
      serializerScratchByNodeId.set(node.id, createPathPointsSvgSerializationScratch());
    }
    if (!compactSerializerScratchByNodeId.has(node.id)) {
      compactSerializerScratchByNodeId.set(node.id, createPathPointsSvgSerializationScratch());
    }
  }

  const run = (compact: boolean) => {
    const started = performance.now();
    let outputLength = 0;
    let firstOutput = '';
    let lastOutput = '';
    for (let index = 0; index < latestPathNodes.length; index += 1) {
      const node = latestPathNodes[index];
      const d = compact
        ? serializePathPointsToSvgDCompactWithScratch(
            node.points,
            node.closed,
            node.subpaths,
            compactSerializerScratchByNodeId.get(node.id)!,
          )
        : serializePathPointsToSvgDWithScratch(
            node.points,
            node.closed,
            node.subpaths,
            serializerScratchByNodeId.get(node.id)!,
          );
      if (index === 0) firstOutput = d;
      if (index === latestPathNodes.length - 1) lastOutput = d;
      outputLength += d.length;
    }
    return {
      elapsedMs: performance.now() - started,
      outputLength,
      firstOutput,
      lastOutput,
    };
  };

  for (let warmup = 0; warmup < 4; warmup += 1) {
    run(false);
    run(true);
  }
  const legacySamples: number[] = [];
  const compactSamples: number[] = [];
  let legacyResult = run(false);
  let compactResult = run(true);
  for (let sample = 0; sample < 12; sample += 1) {
    const compactFirst = sample % 2 === 1;
    const first = run(compactFirst);
    const second = run(!compactFirst);
    if (compactFirst) {
      compactSamples.push(first.elapsedMs);
      legacySamples.push(second.elapsedMs);
      compactResult = first;
      legacyResult = second;
    } else {
      legacySamples.push(first.elapsedMs);
      compactSamples.push(second.elapsedMs);
      legacyResult = first;
      compactResult = second;
    }
  }

  const summarize = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return {
      average: values.reduce((sum, value) => sum + value, 0) / values.length,
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    };
  };
  const legacy = summarize(legacySamples);
  const compact = summarize(compactSamples);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '1');
  svg.setAttribute('height', '1');
  svg.style.position = 'fixed';
  svg.style.left = '-10000px';
  svg.style.top = '0';
  svg.style.opacity = '0';
  svg.style.pointerEvents = 'none';
  const geometryPairs: Array<{ legacy: SVGPathElement; compact: SVGPathElement }> = [];
  for (const node of latestPathNodes) {
    const legacyPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const compactPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    legacyPath.setAttribute('d', serializePathPointsToSvgDWithScratch(
      node.points,
      node.closed,
      node.subpaths,
      serializerScratchByNodeId.get(node.id)!,
    ));
    compactPath.setAttribute('d', serializePathPointsToSvgDCompactWithScratch(
      node.points,
      node.closed,
      node.subpaths,
      compactSerializerScratchByNodeId.get(node.id)!,
    ));
    svg.append(legacyPath, compactPath);
    geometryPairs.push({ legacy: legacyPath, compact: compactPath });
  }
  document.body.appendChild(svg);
  let geometryMatches = true;
  try {
    for (const pair of geometryPairs) {
      const legacyLength = pair.legacy.getTotalLength();
      const compactLength = pair.compact.getTotalLength();
      if (Math.abs(legacyLength - compactLength) > 0.01) {
        geometryMatches = false;
        break;
      }
      for (const ratio of [0, 0.17, 0.39, 0.61, 0.83, 1]) {
        const legacyPoint = pair.legacy.getPointAtLength(legacyLength * ratio);
        const compactPoint = pair.compact.getPointAtLength(compactLength * ratio);
        if (
          Math.abs(legacyPoint.x - compactPoint.x) > 0.02 ||
          Math.abs(legacyPoint.y - compactPoint.y) > 0.02
        ) {
          geometryMatches = false;
          break;
        }
      }
      if (!geometryMatches) break;
    }
  } finally {
    svg.remove();
  }

  return {
    legacyAvgMs: Number(legacy.average.toFixed(3)),
    legacyP95Ms: Number(legacy.p95.toFixed(3)),
    compactAvgMs: Number(compact.average.toFixed(3)),
    compactP95Ms: Number(compact.p95.toFixed(3)),
    legacyOutputLength: legacyResult.outputLength,
    compactOutputLength: compactResult.outputLength,
    geometryMatches,
  };
}

window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__ = {
  getSnapshot: () => {
    if (!latestSnapshot) throw new Error('Canvas scale fixture has not rendered.');
    return latestSnapshot;
  },
  setPose: (frame) => evaluateAndRender(frame),
  benchmarkSerializer: benchmarkPathSerializer,
  benchmarkCompactSerializer: benchmarkCompactPathSerializer,
};
