import { createDocumentAstView } from '../../core/document/ast';
import type { BoneAnimationRecoveryReport } from '../../core/document/boneAnimationModel';
import type { StateMachineRecoveryReport } from '../../core/document/stateMachineModel';
import { getLayerPanelRows } from '../../core/document/layers';
import {
  getProjectRecoveryReport,
  getStateMachineRecoveryReport,
} from '../../core/document/migrations';
import { getActivePage } from '../../core/document/project';
import { getProjectDesignTokens } from '../../core/document/tokens';
import type { DesignNode, FolioProject } from '../../core/document/types';
import { validateProjectIncremental } from '../../core/document/validation';
import {
  getComputeKernelRuntimeStatus,
  getComputeKernels,
  type ComputeKernelRuntimeStatus,
} from '../../core/kernels';
import {
  getHybridGpuRuntimeStatus,
  type HybridGpuRuntimeStatus,
} from '../canvas/gpu/gpuRenderer';
import { packSceneToGpuBatches } from '../canvas/gpu/scenePacker';
import { auditPageAccessibility } from '../codegen/a11yAudit';
import { compileFolioProject } from '../codegen';
import { computeAutoLayoutNodes } from '../layout/autoLayout';
import { validateProjectLogicGraphs } from '../prototype/validator';

export const SPATIAL_CULLING_THRESHOLD = 250;

export type DiagnosticStatus = 'healthy' | 'warning' | 'degraded' | 'error' | 'unavailable';
export type DiagnosticStatusTone = 'healthy' | 'warning' | 'error';

export function getDiagnosticStatusLabel(status: DiagnosticStatus): string {
  switch (status) {
    case 'healthy': return 'OK';
    case 'warning': return 'WARN';
    case 'degraded': return 'FALLBACK';
    case 'unavailable': return 'N/A';
    case 'error': return 'ERR';
  }
}

export function getDiagnosticStatusTone(status: DiagnosticStatus): DiagnosticStatusTone {
  if (status === 'healthy' || status === 'error') return status;
  return 'warning';
}

export function resolveComputeKernelDiagnostic(status: ComputeKernelRuntimeStatus): ProjectHealthCheck {
  const workerFailed =
    status.workerInitializationFailed ||
    status.workerRuntimeFailures > 0 ||
    status.workerFailedJobs > 0 ||
    status.workerProtocolErrors > 0;
  const wasmFailed =
    status.wasmSpatialInitializationStatus === 'failed' ||
    status.wasmSpatialInitializationFailures > 0;

  if (workerFailed || wasmFailed) {
    const failures = [
      workerFailed
        ? `Worker failure(s): init=${status.workerInitializationFailed ? 1 : 0}, crash=${status.workerRuntimeFailures}, job=${status.workerFailedJobs}, protocol=${status.workerProtocolErrors}.`
        : '',
      wasmFailed ? `WASM spatial initialization failed ${status.wasmSpatialInitializationFailures || 1} time(s).` : '',
    ].filter(Boolean).join(' ');
    return {
      id: 'compute-kernels',
      label: 'WASM Spatial & Worker Compute Engine',
      status: 'error',
      summary: failures,
    };
  }

  const workerStatus: DiagnosticStatus = !status.workerSupported
    ? 'unavailable'
    : !status.workerActive || status.workerCompletedJobs === 0 || status.workerFallbackJobs > 0
      ? 'degraded'
      : 'healthy';
  const wasmStatus: DiagnosticStatus = !status.wasmSupported
    ? 'unavailable'
    : status.wasmSpatialInitializationStatus === 'active' &&
        status.wasmSpatialActive &&
        status.spatialBackend === 'wasm'
      ? 'healthy'
      : 'degraded';

  const componentStatuses = [workerStatus, wasmStatus];
  const diagnosticStatus: DiagnosticStatus =
    componentStatuses.every((item) => item === 'unavailable')
      ? 'unavailable'
      : componentStatuses.some((item) => item === 'degraded' || item === 'warning')
        ? 'degraded'
        : componentStatuses.some((item) => item === 'unavailable')
          ? 'degraded'
          : 'healthy';

  const workerDetail = workerStatus === 'healthy'
    ? `Worker active (${status.workerCompletedJobs} verified job(s))`
    : workerStatus === 'unavailable'
      ? 'Worker unavailable in this environment'
      : status.workerActive
        ? `Worker started; ${status.workerFallbackJobs} fallback job(s), ${status.workerCompletedJobs} verified worker job(s)`
        : 'Worker not active; TypeScript sync fallback is in use';
  const wasmDetail = wasmStatus === 'healthy'
    ? 'WASM spatial active'
    : wasmStatus === 'unavailable'
      ? 'WASM unavailable in this environment'
      : status.wasmSpatialInitializationStatus === 'initializing'
        ? 'WASM spatial initialization in progress; TypeScript fallback is active'
        : status.wasmSpatialInitializationStatus === 'not-started'
          ? 'WASM spatial not initialized; TypeScript fallback is active'
          : `WASM spatial inactive; ${status.spatialBackend.toUpperCase()} fallback is active`;

  return {
    id: 'compute-kernels',
    label: 'WASM Spatial & Worker Compute Engine',
    status: diagnosticStatus,
    summary: `${workerDetail} · ${wasmDetail} · ${status.spatialBackend.toUpperCase()} spatial backend.`,
  };
}

export function resolveSpatialCullingDiagnostic(
  activeNodeCount: number,
  computeStatus: ComputeKernelRuntimeStatus,
  gpuStatus: HybridGpuRuntimeStatus,
): ProjectHealthCheck {
  if (
    gpuStatus.initializationFailures > 0 ||
    gpuStatus.renderFailures > 0 ||
    computeStatus.wasmSpatialInitializationStatus === 'failed' ||
    computeStatus.wasmSpatialInitializationFailures > 0
  ) {
    return {
      id: 'spatial-culling',
      label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
      status: 'error',
      summary: `Runtime failure detected: GPU init ${gpuStatus.initializationFailures}, GPU render ${gpuStatus.renderFailures}, WASM init ${computeStatus.wasmSpatialInitializationFailures}.${gpuStatus.lastError ? ` Last GPU error: ${gpuStatus.lastError}` : ''}`,
    };
  }

  if (activeNodeCount < SPATIAL_CULLING_THRESHOLD) {
    return {
      id: 'spatial-culling',
      label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
      status: 'healthy',
      summary: `Standby: ${activeNodeCount}/${SPATIAL_CULLING_THRESHOLD} nodes; viewport culling and Hybrid GPU are not required for this scene size.`,
    };
  }

  if (gpuStatus.activeInstances > 0 && !gpuStatus.allOperational) {
    return {
      id: 'spatial-culling',
      label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
      status: 'unavailable',
      summary: 'Hybrid GPU viewport mounted, but one or more required canvas rendering contexts are unavailable.',
    };
  }

  if (gpuStatus.backend === 'svg-dom') {
    return {
      id: 'spatial-culling',
      label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
      status: 'unavailable',
      summary: 'Hybrid GPU contexts are unavailable; the renderer cannot activate its GPU or Canvas2D layers.',
    };
  }

  if (!gpuStatus.active || !gpuStatus.backend) {
    return {
      id: 'spatial-culling',
      label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
      status: 'degraded',
      summary: `Scene requires viewport optimization (${activeNodeCount} nodes), but no Hybrid GPU renderer is currently active; the SVG/TypeScript path remains in use.`,
    };
  }

  const spatialFallback = computeStatus.spatialBackend === 'ts-default';
  const gpuFallback = gpuStatus.backends.includes('canvas2d-tiled');
  const diagnosticStatus: DiagnosticStatus = spatialFallback || gpuFallback ? 'degraded' : 'healthy';
  const backendSummary = gpuStatus.backends.map((backend) => backend.toUpperCase()).join(', ');
  const summary = [
    `Hybrid renderer ${backendSummary} active across ${gpuStatus.activeInstances} instance(s)`,
    spatialFallback ? 'TypeScript spatial-index fallback active' : `${computeStatus.spatialBackend.toUpperCase()} spatial index active`,
    gpuFallback ? 'Canvas2D tile fallback active' : '',
  ].filter(Boolean).join(' · ');

  return {
    id: 'spatial-culling',
    label: 'Canvas Viewport Spatial Culling & Hybrid GPU',
    status: diagnosticStatus,
    summary,
  };
}

export interface ProjectHealthCheck {
  readonly id: string;
  readonly label: string;
  readonly status: DiagnosticStatus;
  readonly summary: string;
}

export interface NodeTypeBreakdown {
  readonly frame: number;
  readonly rect: number;
  readonly ellipse: number;
  readonly path: number;
  readonly text: number;
  readonly image: number;
  readonly group: number;
  readonly componentInstance: number;
}

export interface ProjectHealthSnapshot {
  readonly projectName: string;
  readonly activePageId: string;
  readonly activePageName: string;
  readonly pageCount: number;
  readonly totalProjectNodes: number;
  readonly activePageNodeCount: number;
  readonly maxNestingDepth: number;
  readonly componentMasterCount: number;
  readonly componentInstanceCount: number;
  readonly designTokenCount: number;
  readonly themeCount: number;
  readonly logicGraphCount: number;
  readonly animationClipCount: number;
  readonly stateMachineCount: number;
  readonly customCodeModuleCount: number;
  readonly spatialCullingActive: boolean;
  readonly spatialCullingThreshold: number;
  readonly historyUndoCount: number;
  readonly historyRedoCount: number;
  readonly a11yScore: number;
  readonly computeKernels: ComputeKernelRuntimeStatus;
  readonly gpuRuntime: HybridGpuRuntimeStatus;
  readonly nodeBreakdown: NodeTypeBreakdown;
  readonly boneAnimationRecovery: BoneAnimationRecoveryReport | null;
  readonly stateMachineRecovery: StateMachineRecoveryReport | null;
  readonly checks: readonly ProjectHealthCheck[];
}

export interface SceneProfileStageResult {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  readonly detail: string;
}

export interface LiveSceneProfileResult {
  readonly ranAtIso: string;
  readonly totalDurationMs: number;
  readonly rating: 'fast' | 'moderate' | 'heavy';
  readonly stages: readonly SceneProfileStageResult[];
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function roundMs(ms: number): number {
  return Math.round(Math.max(0, ms) * 100) / 100;
}

function computeMaxNestingDepth(nodes: readonly DesignNode[]): number {
  const parentById = new Map<string, string | null | undefined>();
  for (const node of nodes) {
    parentById.set(node.id, node.parentId);
  }
  let maxDepth = 0;
  for (const node of nodes) {
    let depth = 1;
    let current = node.parentId;
    const seen = new Set<string>([node.id]);
    while (current && !seen.has(current) && depth < 64) {
      seen.add(current);
      depth += 1;
      current = parentById.get(current);
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  return maxDepth;
}

function countNodeBreakdown(nodes: readonly DesignNode[]): NodeTypeBreakdown {
  let frame = 0;
  let rect = 0;
  let ellipse = 0;
  let path = 0;
  let text = 0;
  let image = 0;
  let group = 0;
  let componentInstance = 0;

  for (const node of nodes) {
    switch (node.type) {
      case 'frame':
        frame += 1;
        break;
      case 'rect':
        rect += 1;
        break;
      case 'ellipse':
        ellipse += 1;
        break;
      case 'path':
        path += 1;
        break;
      case 'text':
        text += 1;
        break;
      case 'image':
        image += 1;
        break;
      case 'group':
        group += 1;
        break;
      case 'component-instance':
        componentInstance += 1;
        break;
    }
  }

  return { frame, rect, ellipse, path, text, image, group, componentInstance };
}

/**
 * Computes a deterministic structural & cross-studio health snapshot for a FolioProject.
 */
export function analyzeProjectHealth(
  project: FolioProject,
  options: {
    activePageId?: string;
    historyUndoCount?: number;
    historyRedoCount?: number;
  } = {},
): ProjectHealthSnapshot {
  const activePage =
    (options.activePageId ? project.pages.find((page) => page.id === options.activePageId) : undefined)
    ?? getActivePage(project);

  const activeNodes = activePage.document.nodes;
  const totalProjectNodes = project.pages.reduce((sum, page) => sum + page.document.nodes.length, 0);
  const componentInstanceCount = project.pages.reduce(
    (sum, page) => sum + page.document.nodes.filter((n) => n.type === 'component-instance').length,
    0,
  );
  const designTokens = getProjectDesignTokens(project);
  const nodeBreakdown = countNodeBreakdown(activeNodes);
  const maxNestingDepth = computeMaxNestingDepth(activeNodes);

  const validationResult = validateProjectIncremental(null, project);
  const logicReport = validateProjectLogicGraphs(project);
  const logicErrors = logicReport.errors;
  const logicWarnings = logicReport.warnings;

  const a11y = auditPageAccessibility(project, activePage);

  // Check orphan animation target nodes and bone tracks across all pages and components
  const nodeIdsByPage = new Map<string, Set<string>>();
  const boneIdsByPageRig = new Map<string, Map<string, Set<string>>>();
  for (const page of project.pages) {
    nodeIdsByPage.set(page.id, new Set(page.document.nodes.map((node) => node.id)));
    const rigMap = new Map<string, Set<string>>();
    for (const rig of page.document.rigs ?? []) {
      rigMap.set(rig.id, new Set(rig.bones.map((bone) => bone.id)));
    }
    boneIdsByPageRig.set(page.id, rigMap);
  }
  let orphanAnimationTracks = 0;
  let orphanBoneTracks = 0;
  for (const clip of project.animations ?? []) {
    const validIds = nodeIdsByPage.get(clip.pageId);
    for (const track of clip.tracks) {
      if (!validIds || !validIds.has(track.targetNodeId)) {
        orphanAnimationTracks += 1;
      }
    }
    const pageRigMap = boneIdsByPageRig.get(clip.pageId);
    for (const bt of clip.boneTracks ?? []) {
      if (!pageRigMap?.get(bt.rigId)?.has(bt.boneId)) {
        orphanBoneTracks += 1;
      }
    }
  }
  for (const comp of project.components) {
    const compNodeIds = new Set(comp.document.nodes.map((node) => node.id));
    const compRigMap = new Map<string, Set<string>>();
    for (const rig of comp.document.rigs ?? []) {
      compRigMap.set(rig.id, new Set(rig.bones.map((bone) => bone.id)));
    }
    for (const clip of comp.animations ?? []) {
      for (const track of clip.tracks) {
        if (!compNodeIds.has(track.targetNodeId)) {
          orphanAnimationTracks += 1;
        }
      }
      for (const bt of clip.boneTracks ?? []) {
        if (!compRigMap.get(bt.rigId)?.has(bt.boneId)) {
          orphanBoneTracks += 1;
        }
      }
    }
  }

  const totalOrphanMotionTracks = orphanAnimationTracks + orphanBoneTracks;
  const boneAnimationRecovery = getProjectRecoveryReport(project.metadata.id);
  const stateMachineRecovery = getStateMachineRecoveryReport(project.metadata.id);
  const stateMachineCount =
    (project.stateMachines?.length ?? 0) +
    project.components.reduce((sum, comp) => sum + (comp.stateMachines?.length ?? 0), 0);
  const computeKernels = getComputeKernelRuntimeStatus();
  const gpuRuntime = getHybridGpuRuntimeStatus();

  const checks: ProjectHealthCheck[] = [
    {
      id: 'schema-validation',
      label: '.flop v2 Schema & Referential Integrity',
      status: validationResult.ok ? 'healthy' : 'error',
      summary: validationResult.ok
        ? 'All pages, components, tokens, and references passed incremental validation.'
        : `Schema validation failed: ${validationResult.error ?? 'Invalid project structure.'}`,
    },
    {
      id: 'accessibility-score',
      label: `WCAG 2.1 AA Accessibility (${activePage.name})`,
      status: a11y.errorCount > 0 ? 'error' : a11y.warningCount > 0 ? 'warning' : 'healthy',
      summary:
        a11y.issues.length === 0
          ? `Score 100/100 · ${a11y.passedChecks} checks passed.`
          : `Score ${a11y.score}/100 · ${a11y.errorCount} error(s), ${a11y.warningCount} warning(s), ${a11y.infoCount} info.`,
    },
    {
      id: 'node-logic-health',
      label: 'Node Logic Graph Semantics',
      status: logicErrors.length > 0 ? 'error' : logicWarnings.length > 0 ? 'warning' : 'healthy',
      summary:
        (project.logicGraphs?.length ?? 0) === 0
          ? 'No logic graphs authored yet.'
          : logicErrors.length === 0 && logicWarnings.length === 0
            ? `${project.logicGraphs.length} graph(s) verified with 0 semantic issues.`
            : `${logicErrors.length} error(s), ${logicWarnings.length} warning(s) across ${project.logicGraphs.length} graph(s).`,
    },
    {
      id: 'motion-health',
      label: 'Motion & Keyframe Targets',
      status: totalOrphanMotionTracks > 0 ? 'warning' : 'healthy',
      summary:
        (project.animations?.length ?? 0) === 0 &&
        !project.components.some((comp) => (comp.animations?.length ?? 0) > 0)
          ? 'No animation clips authored yet.'
          : totalOrphanMotionTracks === 0
            ? `${(project.animations?.length ?? 0) + project.components.reduce((sum, c) => sum + (c.animations?.length ?? 0), 0)} clip(s) cleanly bound to existing AST nodes and rigs.`
            : `${orphanAnimationTracks} node track(s) and ${orphanBoneTracks} bone track(s) reference missing targets.`,
    },
    resolveSpatialCullingDiagnostic(activeNodes.length, computeKernels, gpuRuntime),
    resolveComputeKernelDiagnostic(computeKernels),
  ];

  if (boneAnimationRecovery && boneAnimationRecovery.entries.length > 0) {
    const reasonSet = [...new Set(boneAnimationRecovery.entries.map((entry) => entry.reason))];
    const persistenceText = boneAnimationRecovery.persistedToStorage
      ? 'Recovered project persisted to IndexedDB.'
      : 'Recovered in memory (save or autosave will persist).';
    checks.push({
      id: 'bone-animation-recovery',
      label: 'Bone Animation Recovery & Migration',
      status: boneAnimationRecovery.discardedTrackCount > 0 ? 'warning' : 'healthy',
      summary:
        boneAnimationRecovery.discardedTrackCount > 0
          ? `Discarded ${boneAnimationRecovery.discardedTrackCount} invalid bone track(s) (${reasonSet.join(', ')}); preserved ${boneAnimationRecovery.preservedValidTrackCount} valid track(s). ${persistenceText}`
          : `Normalized/migrated ${boneAnimationRecovery.preservedValidTrackCount} valid bone track(s) (${reasonSet.join(', ')}). ${persistenceText}`,
    });
  }

  if (stateMachineRecovery && stateMachineRecovery.recovered) {
    checks.push({
      id: 'state-machine-recovery',
      label: 'Animation State Machine Recovery',
      status:
        stateMachineRecovery.droppedMachineCount > 0 || stateMachineRecovery.droppedTransitionCount > 0
          ? 'warning'
          : 'healthy',
      summary: `Recovered state machines: ${stateMachineRecovery.droppedMachineCount} dropped machine(s), ${stateMachineRecovery.unboundClipStateCount} unbound clip(s), ${stateMachineRecovery.repairedDefaultStateCount} repaired default state(s), ${stateMachineRecovery.droppedTransitionCount} dropped transition(s).`,
    });
  }

  return {
    projectName: project.metadata.name,
    activePageId: activePage.id,
    activePageName: activePage.name,
    pageCount: project.pages.length,
    totalProjectNodes,
    activePageNodeCount: activeNodes.length,
    maxNestingDepth,
    componentMasterCount: project.components.length,
    componentInstanceCount,
    designTokenCount: designTokens.tokens.length,
    themeCount: designTokens.themes.length,
    logicGraphCount: project.logicGraphs.length,
    animationClipCount: project.animations?.length ?? 0,
    stateMachineCount,
    customCodeModuleCount: project.codeModules?.length ?? 0,
    spatialCullingActive: activeNodes.length >= SPATIAL_CULLING_THRESHOLD,
    spatialCullingThreshold: SPATIAL_CULLING_THRESHOLD,
    historyUndoCount: options.historyUndoCount ?? 0,
    historyRedoCount: options.historyRedoCount ?? 0,
    a11yScore: a11y.score,
    computeKernels,
    gpuRuntime,
    nodeBreakdown,
    boneAnimationRecovery,
    stateMachineRecovery,
    checks,
  };
}

/**
 * Executes a non-destructive on-demand micro-profile across Folio's core runtime engines
 * for the active page and returns deterministic stage timings in milliseconds.
 */
export function runLiveSceneProfile(
  project: FolioProject,
  activePageId?: string,
): LiveSceneProfileResult {
  const activePage =
    (activePageId ? project.pages.find((page) => page.id === activePageId) : undefined)
    ?? getActivePage(project);
  const doc = activePage.document;

  const stages: SceneProfileStageResult[] = [];

  const measure = (id: string, label: string, fn: () => string) => {
    const start = nowMs();
    const detail = fn();
    const durationMs = roundMs(nowMs() - start);
    stages.push({ id, label, durationMs, detail });
  };

  measure('ast-view', 'AST Document View', () => {
    const view = createDocumentAstView(doc, {
      projectId: project.metadata.id,
      owner: { kind: 'page', id: activePage.id },
      documentId: doc.id,
    });
    return `${view.getPaintOrder().length} indexed nodes`;
  });

  measure('layer-tree', 'Layer Tree Derivation', () => {
    const rows = getLayerPanelRows(doc.nodes, []);
    return `${rows.length} flattened rows`;
  });

  measure('auto-layout', 'Auto-Layout Solver', () => {
    const solved = computeAutoLayoutNodes(doc.nodes, { breakpoint: 'desktop' });
    return `${solved.length} nodes solved`;
  });

  measure('spatial-index', 'FlatGrid Spatial Index', () => {
    const kernel = getComputeKernels().spatial;
    const index = kernel.buildIndex(
      doc.nodes.map((node, zIndex) => ({
        id: node.id,
        minX: node.x,
        minY: node.y,
        maxX: node.x + node.width,
        maxY: node.y + node.height,
        zIndex,
      })),
    );
    const hits = index.queryRect({
      minX: 0,
      minY: 0,
      maxX: doc.width,
      maxY: doc.height,
    });
    return `${hits.length} hits (${kernel.backend})`;
  });

  measure('gpu-scene-pack', 'Hybrid GPU Batch Packer', () => {
    const packed = packSceneToGpuBatches(doc.nodes, {
      viewportRect: { x: 0, y: 0, width: doc.width, height: doc.height },
    });
    const kb = Math.round((packed.instanceData.byteLength / 1024) * 10) / 10;
    return `${packed.instanceCount} GPU quads (${kb} KB) · ${packed.richNodes.length} tiled`;
  });

  measure('a11y-audit', 'WCAG 2.1 AA Audit', () => {
    const report = auditPageAccessibility(project, activePage);
    return `Score ${report.score}/100 (${report.issues.length} findings)`;
  });

  measure('compile-html', 'HTML / CSS Compiler', () => {
    const output = compileFolioProject(project, {
      target: 'html-css',
      pageId: activePage.id,
      includeAllPages: true,
    });
    return `${output.files.length} files · ${output.summary.mappedNodeCount} mapped`;
  });

  measure('compile-react', 'React TSX Compiler', () => {
    const output = compileFolioProject(project, {
      target: 'react',
      pageId: activePage.id,
      includeAllPages: true,
    });
    return `${output.files.length} files · ${project.components.length} components`;
  });

  measure('incremental-validation', 'Incremental Project Validation', () => {
    const res = validateProjectIncremental(null, project);
    return res.ok ? 'Valid (.flop v2)' : (res.error ?? 'Validation error');
  });

  const totalDurationMs = roundMs(stages.reduce((sum, stage) => sum + stage.durationMs, 0));
  const rating: LiveSceneProfileResult['rating'] =
    totalDurationMs <= 25 ? 'fast' : totalDurationMs <= 80 ? 'moderate' : 'heavy';

  return {
    ranAtIso: new Date().toISOString(),
    totalDurationMs,
    rating,
    stages,
  };
}
