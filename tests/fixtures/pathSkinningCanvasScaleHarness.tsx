import { render } from 'preact';
import type { PathNode } from '../../src/core/document/types';
import { createDefaultDesignTokens } from '../../src/core/document/tokens';
import { Canvas } from '../../src/engines/canvas/Canvas';
import { evaluateDocumentWithRigsAtTime } from '../../src/engines/animation';
import {
  createPathSkinningBenchmarkPoseInput,
  createPathSkinningBenchmarkScene,
} from '../../scripts/pathSkinningBenchmark';

interface CanvasScaleSnapshot {
  readonly pathCount: number;
  readonly renderedPathCount: number;
  readonly mainGeometryPathCount: number;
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
    };
  }
}

const PATH_COUNT = 48;
const ANCHORS_PER_PATH = 512;
const scene = createPathSkinningBenchmarkScene(PATH_COUNT, ANCHORS_PER_PATH, 'Canvas Scale');
const sourceGeometry = JSON.stringify(scene.document.nodes);
const rootElement = document.getElementById('canvas-root');
if (!rootElement) throw new Error('Canvas scale fixture root was not found.');
const root: HTMLElement = rootElement;
let latestSnapshot: CanvasScaleSnapshot | null = null;

function evaluateAndRender(frame: number): CanvasScaleSnapshot {
  const started = performance.now();
  const evaluationStarted = performance.now();
  const result = evaluateDocumentWithRigsAtTime(
    scene.document,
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
  if (!firstPath || !lastPath) {
    throw new Error('Canvas did not render the first and last skinned PathNodes.');
  }

  let changedAnchorCount = 0;
  for (const sourceNode of scene.document.nodes) {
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
  latestSnapshot = {
    pathCount: scene.document.nodes.length,
    renderedPathCount: allPaths.length,
    mainGeometryPathCount: mainGeometryPaths.length,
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
    sourceUnchanged: JSON.stringify(scene.document.nodes) === sourceGeometry,
  };
  return latestSnapshot;
}

evaluateAndRender(0);

window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__ = {
  getSnapshot: () => {
    if (!latestSnapshot) throw new Error('Canvas scale fixture has not rendered.');
    return latestSnapshot;
  },
  setPose: (frame) => evaluateAndRender(frame),
};
