import { render } from 'preact';
import type {
  AnimationClip,
  DesignNode,
  BonePathPointWeights,
  FolioDocument,
  PathNode,
} from '../../src/core/document/types';
import { createBlankProject, createFrameNode } from '../../src/core/document/factory';
import { createDefaultDesignTokens } from '../../src/core/document/tokens';
import { Canvas } from '../../src/engines/canvas/Canvas';
import { evaluateDocumentWithRigsAtTime } from '../../src/engines/animation';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../../src/core/transform';
import {
  addBoneToRigFromDrag,
  bindPathPointsToRig,
  createRigFromDrag,
} from '../../src/engines/rig';

interface CanvasPathSnapshot {
  readonly pathD: string;
  readonly fill: string;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly renderer: string;
  readonly rigValid: boolean;
  readonly diagnostics: readonly unknown[];
  readonly changedPointCount: number;
  readonly forearmTip: { readonly x: number; readonly y: number };
  readonly sourceUnchanged: boolean;
  readonly frameTransform: string;
  readonly parentId: string | null;
}

declare global {
  interface Window {
    __FOLIO_PATH_SKINNING_CANVAS__?: {
      getSnapshot: () => CanvasPathSnapshot;
      setPose: (rotationDeg: number, morphTimeMs?: number) => CanvasPathSnapshot;
      getCanonicalPathPoints: () => ReadonlyArray<{ id: string; x: number; y: number }>;
    };
  }
}

const project = createBlankProject('FOLIO Path Skinning Canvas Browser');
const baseDocument = project.pages[0].document;
const pathPoints = [
  { id: 'character-p0', x: 90, y: 30, pointType: 'corner' as const },
  { id: 'character-p1', x: 145, y: 30, pointType: 'corner' as const },
  { id: 'character-p2', x: 170, y: 55, pointType: 'corner' as const },
  { id: 'character-p3', x: 200, y: 65, pointType: 'corner' as const },
  { id: 'character-p4', x: 245, y: 65, pointType: 'corner' as const },
  { id: 'character-p5', x: 260, y: 80, pointType: 'corner' as const },
  { id: 'character-p6', x: 245, y: 100, pointType: 'corner' as const },
  { id: 'character-p7', x: 200, y: 90, pointType: 'corner' as const },
  { id: 'character-p8', x: 170, y: 115, pointType: 'corner' as const },
  { id: 'character-p9', x: 155, y: 185, pointType: 'corner' as const },
  { id: 'character-p10', x: 85, y: 185, pointType: 'corner' as const },
  { id: 'character-p11', x: 75, y: 115, pointType: 'corner' as const },
  { id: 'character-p12', x: 25, y: 100, pointType: 'corner' as const },
  { id: 'character-p13', x: 15, y: 85, pointType: 'corner' as const },
  { id: 'character-p14', x: 25, y: 70, pointType: 'corner' as const },
  { id: 'character-p15', x: 75, y: 90, pointType: 'corner' as const },
];

const characterFrame = {
  ...createFrameNode(40, 35, 460, 400, { name: 'Transformed Character Frame' }),
  id: 'character-frame',
  rotation: 17,
  scaleX: 1.15,
  scaleY: 0.85,
};

const characterPath: PathNode = {
  id: 'character-path',
  name: 'Rigged Character Silhouette',
  type: 'path',
  x: 80,
  y: 80,
  width: 280,
  height: 220,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  opacity: 1,
  visible: true,
  locked: false,
  onCanvas: true,
  parentId: characterFrame.id,
  points: pathPoints,
  closed: true,
  style: {
    fill: '#E85D3C',
    stroke: '#172033',
    strokeWidth: 4,
    fillRule: 'nonzero',
  },
};

const sceneHierarchy = new Map<string, DesignNode>([[characterFrame.id, characterFrame], [characterPath.id, characterPath]]);
const pathWorldMatrix = computeNodeWorldMatrix(characterPath, sceneHierarchy);
const rootHeadWorld = applyMatrixToPoint(pathWorldMatrix, { x: characterPath.x + 150, y: characterPath.y + 75 });
const rootTailWorld = applyMatrixToPoint(pathWorldMatrix, { x: characterPath.x + 200, y: characterPath.y + 75 });
const forearmTipWorld = applyMatrixToPoint(pathWorldMatrix, { x: characterPath.x + 265, y: characterPath.y + 75 });

const rootBuilt = createRigFromDrag(
  rootHeadWorld,
  rootTailWorld,
  {
    rigId: 'character-rig',
    rootBoneId: 'bone-upper-arm',
    rootBoneName: 'Upper arm',
    name: 'Character Rig',
    now: '2026-12-15T00:00:00.000Z',
  },
);
const forearmBuilt = addBoneToRigFromDrag(
  rootBuilt.rig,
  rootTailWorld,
  forearmTipWorld,
  {
    parentBoneId: rootBuilt.rootBoneId,
    attachRatio: 1,
    boneId: 'bone-forearm',
    name: 'Forearm',
    now: '2026-12-15T00:00:00.000Z',
  },
);

const weightByPointId = new Map<string, BonePathPointWeights['influences']>();
for (const point of pathPoints) {
  weightByPointId.set(point.id, [{ boneId: rootBuilt.rootBoneId, weight: 1 }]);
}
weightByPointId.set('character-p3', [
  { boneId: rootBuilt.rootBoneId, weight: 0.5 },
  { boneId: forearmBuilt.boneId, weight: 0.5 },
]);
weightByPointId.set('character-p4', [
  { boneId: rootBuilt.rootBoneId, weight: 0.15 },
  { boneId: forearmBuilt.boneId, weight: 0.85 },
]);
weightByPointId.set('character-p5', [{ boneId: forearmBuilt.boneId, weight: 1 }]);
weightByPointId.set('character-p6', [{ boneId: forearmBuilt.boneId, weight: 1 }]);
weightByPointId.set('character-p7', [
  { boneId: rootBuilt.rootBoneId, weight: 0.5 },
  { boneId: forearmBuilt.boneId, weight: 0.5 },
]);

const binding = bindPathPointsToRig(
  forearmBuilt.rig,
  characterPath,
  pathPoints.map((point) => ({
    pointId: point.id,
    influences: weightByPointId.get(point.id) ?? [],
  })),
  { bindingId: 'character-path-skin', now: '2026-12-15T00:00:00.000Z' },
);
if (!binding.ok) {
  throw new Error(binding.reason ?? 'Could not author character Path skin weights.');
}

const sourceDocument: FolioDocument = {
  ...baseDocument,
  nodes: [characterFrame, characterPath],
  rigs: [binding.rig],
};
const morphSnapshot = (scaleX: number, scaleY: number, offsetY: number): string => JSON.stringify({
  v: 1,
  closed: true,
  points: pathPoints.map((point) => ({
    x: 140 + (point.x - 140) * scaleX,
    y: 110 + (point.y - 110) * scaleY + offsetY,
    pt: 'c',
  })),
  w: characterPath.width,
  h: characterPath.height,
  morph: { matchMode: 'index' },
});
const morphClip: AnimationClip = {
  id: 'character-morph-clip',
  name: 'Character Shape Flex',
  pageId: project.pages[0].id,
  durationMs: 1000,
  loop: false,
  autoplay: true,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
  tracks: [{
    id: 'character-path-morph-track',
    targetNodeId: characterPath.id,
    property: 'pathMorph',
    keyframes: [
      { id: 'character-morph-from', timeMs: 0, value: morphSnapshot(1, 1, 0), easing: 'linear' },
      { id: 'character-morph-to', timeMs: 1000, value: morphSnapshot(1.12, 0.9, 8), easing: 'linear' },
    ],
  }],
};
const originalCanonicalPoints = JSON.stringify(characterPath.points);
const rootElement = document.getElementById('canvas-root');
if (!rootElement) throw new Error('Canvas fixture root was not found.');
const root: HTMLElement = rootElement;

let latestSnapshot: CanvasPathSnapshot | null = null;

function evaluateAndRender(rotationDeg: number, morphTimeMs?: number): CanvasPathSnapshot {
  const result = evaluateDocumentWithRigsAtTime(
    sourceDocument,
    morphTimeMs === undefined ? undefined : [morphClip],
    morphTimeMs ?? 0,
    {
      [binding.rig.id]: {
        [forearmBuilt.boneId]: { rotationDeg },
      },
    },
  );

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

  const renderedPath = root.querySelector<SVGPathElement>(
    '.artboard [data-node-id="character-path"] path[fill]',
  );
  if (!renderedPath) {
    throw new Error('Skinned character Path was not emitted into the Canvas SVG scene.');
  }
  const bbox = renderedPath.getBBox();
  const evaluatedPath = result.document.nodes.find(
    (node): node is PathNode => node.id === characterPath.id && node.type === 'path',
  );
  if (!evaluatedPath) throw new Error('Unified Motion Runtime dropped the character PathNode.');

  const originalById = new Map(characterPath.points.map((point) => [point.id, point]));
  let changedPointCount = 0;
  for (const point of evaluatedPath.points) {
    const original = originalById.get(point.id);
    if (original && (Math.abs(original.x - point.x) > 0.01 || Math.abs(original.y - point.y) > 0.01)) {
      changedPointCount += 1;
    }
  }
  const forearmTip = evaluatedPath.points.find((point) => point.id === 'character-p5');
  if (!forearmTip) throw new Error('Character forearm tip anchor was lost during skinning.');

  latestSnapshot = {
    pathD: renderedPath.getAttribute('d') ?? '',
    fill: renderedPath.getAttribute('fill') ?? '',
    bounds: { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
    renderer: root.querySelector<SVGSVGElement>('.artboard')?.getAttribute('data-renderer') ?? '',
    rigValid: result.rigs.results[0]?.valid === true,
    diagnostics: result.pathSkinningDiagnostics ?? [],
    changedPointCount,
    forearmTip: { x: forearmTip.x, y: forearmTip.y },
    sourceUnchanged: JSON.stringify(characterPath.points) === originalCanonicalPoints,
    frameTransform: root.querySelector<SVGGElement>('.artboard [data-node-id="character-frame"] .canvas-node')?.getAttribute('transform') ?? '',
    parentId: evaluatedPath.parentId ?? null,
  };
  return latestSnapshot;
}

evaluateAndRender(0);

window.__FOLIO_PATH_SKINNING_CANVAS__ = {
  getSnapshot: () => {
    if (!latestSnapshot) throw new Error('Canvas skinning fixture has not rendered.');
    return latestSnapshot;
  },
  setPose: (rotationDeg, morphTimeMs) => evaluateAndRender(rotationDeg, morphTimeMs),
  getCanonicalPathPoints: () =>
    characterPath.points.map((point) => ({ id: point.id, x: point.x, y: point.y })),
};
