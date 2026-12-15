import { createBlankProject, createTriangleNode } from '../src/core/document/factory';
import type { FolioDocument, PathNode } from '../src/core/document/types';
import {
  addBoneToRigFromDrag,
  bindPathPointsToRig,
  createRigFromDrag,
} from '../src/engines/rig';
import { evaluateDocumentWithRigsAtTime } from '../src/engines/animation';

export type PathSkinningBenchmarkScale = 'small' | 'medium' | 'large' | 'stress' | 'standard' | 'all';

export interface PathSkinningBenchmarkOptions {
  readonly scale?: PathSkinningBenchmarkScale;
  readonly samples?: number;
}

export interface PathSkinningScenarioMetrics {
  readonly name: string;
  readonly pathCount: number;
  readonly anchorsPerPath: number;
  readonly totalAnchors: number;
  readonly totalInfluences: number;
  readonly samples: number;
  readonly coldFrameMs: number;
  readonly avgFrameMs: number;
  readonly p50FrameMs: number;
  readonly p95FrameMs: number;
  readonly minFrameMs: number;
  readonly maxFrameMs: number;
  readonly theoreticalFps: number;
  readonly deformedAnchorCount: number;
  readonly diagnosticCount: number;
  readonly rigValid: boolean;
  readonly sourceUnchanged: boolean;
  readonly deterministicMatch: boolean;
  readonly checksum: number;
}

export interface PathSkinningBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarios: readonly PathSkinningScenarioMetrics[];
}

interface ScenarioDefinition {
  readonly name: string;
  readonly pathCount: number;
  readonly anchorsPerPath: number;
}

const SCENARIOS: Record<Exclude<PathSkinningBenchmarkScale, 'standard' | 'all'>, ScenarioDefinition> = {
  small: { name: 'Small', pathCount: 8, anchorsPerPath: 64 },
  medium: { name: 'Medium', pathCount: 24, anchorsPerPath: 256 },
  large: { name: 'Large', pathCount: 48, anchorsPerPath: 512 },
  stress: { name: 'Stress', pathCount: 96, anchorsPerPath: 512 },
};

const STANDARD_SCALES: readonly (keyof typeof SCENARIOS)[] = ['small', 'medium', 'large'];
const ALL_SCALES: readonly (keyof typeof SCENARIOS)[] = ['small', 'medium', 'large', 'stress'];
const WARMUP_FRAMES = 8;

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(sorted: readonly number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index];
}

function buildPathNode(pathIndex: number, anchorCount: number): PathNode {
  const width = 240;
  const height = 220;
  const centerX = width / 2;
  const centerY = height / 2;
  const radiusX = 92;
  const radiusY = 82;
  const handleLength = Math.min(18, (Math.PI * 2 * Math.min(radiusX, radiusY)) / anchorCount * 0.32);
  const points = Array.from({ length: anchorCount }, (_, index) => {
    const angle = -Math.PI / 2 + (index / anchorCount) * Math.PI * 2;
    const x = centerX + Math.cos(angle) * radiusX;
    const y = centerY + Math.sin(angle) * radiusY;
    const tangentX = -Math.sin(angle);
    const tangentY = Math.cos(angle);
    return {
      id: 'skin-path-' + pathIndex + '-anchor-' + index,
      x: round(x, 4),
      y: round(y, 4),
      handleIn: {
        x: round(x + tangentX * handleLength, 4),
        y: round(y + tangentY * handleLength, 4),
      },
      handleOut: {
        x: round(x - tangentX * handleLength, 4),
        y: round(y - tangentY * handleLength, 4),
      },
      pointType: 'smooth' as const,
    };
  });

  const node = createTriangleNode((pathIndex % 8) * 18, Math.floor(pathIndex / 8) * 18, width, height);
  return {
    ...node,
    id: 'skin-path-' + pathIndex,
    name: 'Skinned Path ' + (pathIndex + 1),
    type: 'path',
    width,
    height,
    points,
    closed: true,
    pathKind: undefined,
    shapeMeta: undefined,
    style: {
      fill: '#E85D3C',
      stroke: '#172033',
      strokeWidth: 2,
      fillRule: 'nonzero',
    },
  };
}

export interface PathSkinningBenchmarkScene {
  readonly document: FolioDocument;
  readonly rigId: string;
  readonly rootBoneId: string;
  readonly childBoneId: string;
  readonly totalAnchors: number;
  readonly totalInfluences: number;
}

function buildScenario(definition: ScenarioDefinition): PathSkinningBenchmarkScene {
  readonly document: FolioDocument;
  readonly rigId: string;
  readonly rootBoneId: string;
  readonly childBoneId: string;
  readonly totalAnchors: number;
  readonly totalInfluences: number;
} {
  const project = createBlankProject('Path Skinning Benchmark - ' + definition.name);
  const root = createRigFromDrag(
    { x: 120, y: 110 },
    { x: 178, y: 110 },
    {
      rigId: 'bench-path-rig-' + definition.name.toLowerCase(),
      rootBoneId: 'bench-upper-bone',
      rootBoneName: 'Upper Segment',
      name: 'Path Skinning Benchmark Rig',
      now: '2026-12-15T00:00:00.000Z',
    },
  );
  const child = addBoneToRigFromDrag(
    root.rig,
    { x: 178, y: 110 },
    { x: 232, y: 110 },
    {
      parentBoneId: root.rootBoneId,
      attachRatio: 1,
      boneId: 'bench-lower-bone',
      name: 'Lower Segment',
      now: '2026-12-15T00:00:00.000Z',
    },
  );

  let rig = child.rig;
  const nodes: PathNode[] = [];
  let totalInfluences = 0;

  for (let pathIndex = 0; pathIndex < definition.pathCount; pathIndex += 1) {
    const node = buildPathNode(pathIndex, definition.anchorsPerPath);
    const pointWeights = node.points.map((point, anchorIndex) => {
      const ratio = anchorIndex / Math.max(1, node.points.length - 1);
      const influences = ratio < 0.43
        ? [{ boneId: root.rootBoneId, weight: 1 }]
        : ratio < 0.57
          ? [
              { boneId: root.rootBoneId, weight: 0.5 },
              { boneId: child.boneId, weight: 0.5 },
            ]
          : [{ boneId: child.boneId, weight: 1 }];
      totalInfluences += influences.length;
      return { pointId: point.id, influences };
    });
    const bound = bindPathPointsToRig(rig, node, pointWeights, {
      bindingId: 'bench-path-binding-' + pathIndex,
      now: '2026-12-15T00:00:00.000Z',
    });
    if (!bound.ok) {
      throw new Error('Could not bind benchmark path ' + node.id + ': ' + (bound.reason ?? 'unknown error'));
    }
    rig = bound.rig;
    nodes.push(node);
  }

  const document: FolioDocument = {
    ...project.pages[0].document,
    width: 1600,
    height: Math.max(900, Math.ceil(definition.pathCount / 8) * 260),
    nodes,
    rigs: [rig],
  };

  return {
    document,
    rigId: rig.id,
    rootBoneId: root.rootBoneId,
    childBoneId: child.boneId,
    totalAnchors: definition.pathCount * definition.anchorsPerPath,
    totalInfluences,
  };
}

function createPoseInput(rigId: string, rootBoneId: string, childBoneId: string, frame: number) {
  const phase = frame * 0.13;
  return {
    [rigId]: {
      [rootBoneId]: { rotationDeg: Math.sin(phase) * 12 },
      [childBoneId]: {
        rotationDeg: 48 + Math.sin(phase * 0.73) * 22,
        stretch: 1 + Math.cos(phase * 0.51) * 0.04,
      },
    },
  };
}

export function createPathSkinningBenchmarkScene(
  pathCount: number,
  anchorsPerPath: number,
  name = 'Canvas',
): PathSkinningBenchmarkScene {
  if (!Number.isInteger(pathCount) || pathCount < 1 || pathCount > 256) {
    throw new Error('Path count must be an integer from 1 to 256.');
  }
  if (!Number.isInteger(anchorsPerPath) || anchorsPerPath < 4 || anchorsPerPath > 2048) {
    throw new Error('Anchors per Path must be an integer from 4 to 2048.');
  }
  return buildScenario({ name, pathCount, anchorsPerPath });
}

export function createPathSkinningBenchmarkPoseInput(
  rigId: string,
  rootBoneId: string,
  childBoneId: string,
  frame: number,
) {
  return createPoseInput(rigId, rootBoneId, childBoneId, frame);
}

function getChecksum(document: FolioDocument): number {
  let checksum = 0;
  for (let index = 0; index < document.nodes.length; index += 1) {
    const node = document.nodes[index];
    if (node.type !== 'path' || node.points.length === 0) continue;
    const first = node.points[0];
    const middle = node.points[Math.floor(node.points.length / 2)];
    const last = node.points[node.points.length - 1];
    checksum += first.x * 0.17 + first.y * 0.19;
    checksum += middle.x * 0.23 + middle.y * 0.29;
    checksum += last.x * 0.31 + last.y * 0.37;
  }
  return checksum;
}

function countDeformedAnchors(source: FolioDocument, evaluated: FolioDocument): number {
  const evaluatedById = new Map(evaluated.nodes.map((node) => [node.id, node]));
  let changed = 0;
  for (const sourceNode of source.nodes) {
    if (sourceNode.type !== 'path') continue;
    const result = evaluatedById.get(sourceNode.id);
    if (!result || result.type !== 'path') continue;
    for (let index = 0; index < sourceNode.points.length; index += 1) {
      const original = sourceNode.points[index];
      const next = result.points[index];
      if (!next) continue;
      if (Math.abs(original.x - next.x) > 0.01 || Math.abs(original.y - next.y) > 0.01) changed += 1;
    }
  }
  return changed;
}

function evaluateFrame(
  document: FolioDocument,
  rigId: string,
  rootBoneId: string,
  childBoneId: string,
  frame: number,
) {
  return evaluateDocumentWithRigsAtTime(
    document,
    undefined,
    frame * (1000 / 60),
    createPoseInput(rigId, rootBoneId, childBoneId, frame),
  );
}

function runScenario(definition: ScenarioDefinition, sampleCount: number): PathSkinningScenarioMetrics {
  const built = buildScenario(definition);
  const originalGeometry = JSON.stringify(built.document.nodes);

  const coldStart = performance.now();
  const coldResult = evaluateFrame(
    built.document,
    built.rigId,
    built.rootBoneId,
    built.childBoneId,
    0,
  );
  const coldFrameMs = performance.now() - coldStart;
  if (!coldResult.rigs.results.some((result) => result.rigId === built.rigId && result.valid)) {
    throw new Error(definition.name + ': benchmark rig failed FK validation.');
  }
  if ((coldResult.pathSkinningDiagnostics?.length ?? 0) > 0) {
    throw new Error(definition.name + ': cold frame emitted path skinning diagnostics.');
  }

  for (let warmup = 0; warmup < WARMUP_FRAMES; warmup += 1) {
    const result = evaluateFrame(
      built.document,
      built.rigId,
      built.rootBoneId,
      built.childBoneId,
      warmup + 1,
    );
    if ((result.pathSkinningDiagnostics?.length ?? 0) > 0) {
      throw new Error(definition.name + ': warmup emitted path skinning diagnostics.');
    }
  }

  const timings: number[] = [];
  let checksum = 0;
  let lastDocument = coldResult.document;
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const start = performance.now();
    const result = evaluateFrame(
      built.document,
      built.rigId,
      built.rootBoneId,
      built.childBoneId,
      WARMUP_FRAMES + sample + 2,
    );
    const elapsed = performance.now() - start;
    timings.push(elapsed);
    if ((result.pathSkinningDiagnostics?.length ?? 0) > 0) {
      throw new Error(definition.name + ': measured frame emitted path skinning diagnostics.');
    }
    lastDocument = result.document;
    checksum += getChecksum(result.document);
  }

  const sortedTimings = [...timings].sort((a, b) => a - b);
  const validationFrame = 37;
  const validationA = evaluateFrame(
    built.document,
    built.rigId,
    built.rootBoneId,
    built.childBoneId,
    validationFrame,
  );
  const validationB = evaluateFrame(
    built.document,
    built.rigId,
    built.rootBoneId,
    built.childBoneId,
    validationFrame,
  );
  const validationChecksumA = getChecksum(validationA.document);
  const validationChecksumB = getChecksum(validationB.document);
  const sourceUnchanged = JSON.stringify(built.document.nodes) === originalGeometry;
  const deterministicMatch = Math.abs(validationChecksumA - validationChecksumB) < 1e-8;
  const deformedAnchorCount = countDeformedAnchors(built.document, lastDocument);
  const avgFrameMs = timings.reduce((sum, value) => sum + value, 0) / Math.max(1, timings.length);

  if (deformedAnchorCount === 0) {
    throw new Error(definition.name + ': no Path anchors were deformed.');
  }
  if (!sourceUnchanged) {
    throw new Error(definition.name + ': canonical source geometry was mutated.');
  }
  if (!deterministicMatch) {
    throw new Error(definition.name + ': repeated evaluation was not deterministic.');
  }

  return {
    name: definition.name,
    pathCount: definition.pathCount,
    anchorsPerPath: definition.anchorsPerPath,
    totalAnchors: built.totalAnchors,
    totalInfluences: built.totalInfluences,
    samples: sampleCount,
    coldFrameMs: round(coldFrameMs, 3),
    avgFrameMs: round(avgFrameMs, 3),
    p50FrameMs: round(percentile(sortedTimings, 0.5), 3),
    p95FrameMs: round(percentile(sortedTimings, 0.95), 3),
    minFrameMs: round(sortedTimings[0] ?? 0, 3),
    maxFrameMs: round(sortedTimings[sortedTimings.length - 1] ?? 0, 3),
    theoreticalFps: Math.round(1000 / Math.max(avgFrameMs, 0.001)),
    deformedAnchorCount,
    diagnosticCount: 0,
    rigValid: true,
    sourceUnchanged,
    deterministicMatch,
    checksum: round(checksum, 4),
  };
}

function resolveScales(scale: PathSkinningBenchmarkScale): readonly ScenarioDefinition[] {
  if (scale === 'standard') return STANDARD_SCALES.map((key) => SCENARIOS[key]);
  if (scale === 'all') return ALL_SCALES.map((key) => SCENARIOS[key]);
  return [SCENARIOS[scale]];
}

export function runPathSkinningBenchmark(
  options: PathSkinningBenchmarkOptions = {},
): PathSkinningBenchmarkReport {
  const scale = options.scale ?? 'standard';
  const sampleCount = Math.max(5, Math.min(500, Math.floor(options.samples ?? 40)));
  const processRef = (globalThis as { process?: { version?: string } }).process;

  return {
    timestamp: new Date().toISOString(),
    nodeVersion: processRef?.version ?? 'unknown',
    scenarios: resolveScales(scale).map((scenario) => runScenario(scenario, sampleCount)),
  };
}

export function formatPathSkinningBenchmarkReport(report: PathSkinningBenchmarkReport): string {
  const lines = [
    'FOLIO Native Path Skinning Benchmark - ' + report.timestamp + ' (Node ' + report.nodeVersion + ')',
    '='.repeat(128),
    'Scenario | Paths | Anchors/path | Total anchors | Influences | Avg ms/frame | P50 ms | P95 ms | Est. FPS | Deformed | Status',
    '-'.repeat(128),
  ];
  for (const scenario of report.scenarios) {
    const status = scenario.rigValid &&
      scenario.diagnosticCount === 0 &&
      scenario.sourceUnchanged &&
      scenario.deterministicMatch &&
      scenario.deformedAnchorCount > 0
      ? 'PASS'
      : 'FAIL';
    lines.push(
      scenario.name.padEnd(8) + ' | ' +
      String(scenario.pathCount).padStart(5) + ' | ' +
      String(scenario.anchorsPerPath).padStart(12) + ' | ' +
      String(scenario.totalAnchors).padStart(13) + ' | ' +
      String(scenario.totalInfluences).padStart(10) + ' | ' +
      scenario.avgFrameMs.toFixed(3).padStart(12) + ' | ' +
      scenario.p50FrameMs.toFixed(3).padStart(6) + ' | ' +
      scenario.p95FrameMs.toFixed(3).padStart(6) + ' | ' +
      String(scenario.theoreticalFps).padStart(8) + ' | ' +
      String(scenario.deformedAnchorCount).padStart(8) + ' | ' +
      status,
    );
  }
  lines.push('='.repeat(128));
  lines.push('FPS is a reciprocal of measured full document evaluation time, not a browser/rendered FPS guarantee.');
  return lines.join('\n');
}
