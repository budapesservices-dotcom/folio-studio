import { describe, expect, it } from 'vitest';
import type { ComputeKernelRuntimeStatus } from '../src/core/kernels';
import type { HybridGpuRuntimeStatus } from '../src/engines/canvas/gpu/gpuRenderer';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { createInteractiveStarterProject } from '../src/app/workspace/nodeLogicGraphHelpers';
import {
  analyzeProjectHealth,
  getDiagnosticStatusLabel,
  getDiagnosticStatusTone,
  resolveComputeKernelDiagnostic,
  resolveSpatialCullingDiagnostic,
  runLiveSceneProfile,
  SPATIAL_CULLING_THRESHOLD,
} from '../src/engines/diagnostics/studioProfiler';

const healthyComputeStatus: ComputeKernelRuntimeStatus = {
  spatialBackend: 'wasm',
  vectorBackend: 'ts-default',
  layoutBackend: 'ts-default',
  a11yBackend: 'ts-default',
  wasmSupported: true,
  wasmSpatialActive: true,
  wasmModuleBytes: 190,
  wasmSpatialInitializationStatus: 'active',
  wasmSpatialInitializationFailures: 0,
  workerSupported: true,
  workerActive: true,
  workerInitializationAttempted: true,
  workerInitializationFailed: false,
  workerRuntimeFailures: 0,
  workerCompletedJobs: 12,
  workerFallbackJobs: 0,
  workerFailedJobs: 0,
  workerCancelledJobs: 0,
  workerStaleResultsDropped: 0,
  workerProtocolErrors: 0,
};

const healthyGpuStatus: HybridGpuRuntimeStatus = {
  active: true,
  activeInstances: 1,
  backend: 'webgl2',
  backends: ['webgl2'],
  allOperational: true,
  initializationFailures: 0,
  renderFailures: 0,
  lastError: null,
};

describe('Scene Profiler runtime backend diagnostics', () => {
  it('reports healthy only when WASM, Worker and the accelerated viewport backend are active', () => {
    expect(resolveComputeKernelDiagnostic(healthyComputeStatus).status).toBe('healthy');
    expect(resolveSpatialCullingDiagnostic(500, healthyComputeStatus, healthyGpuStatus).status).toBe('healthy');
  });

  it('reports degraded when the runtime is using synchronous and Canvas2D fallbacks', () => {
    const fallbackComputeStatus: ComputeKernelRuntimeStatus = {
      ...healthyComputeStatus,
      spatialBackend: 'ts-default',
      wasmSpatialActive: false,
      wasmSpatialInitializationStatus: 'not-started',
      workerActive: false,
      workerInitializationAttempted: false,
      workerCompletedJobs: 0,
    };
    const fallbackGpuStatus: HybridGpuRuntimeStatus = {
      ...healthyGpuStatus,
      backend: 'canvas2d-tiled',
      backends: ['canvas2d-tiled'],
    };

    expect(resolveComputeKernelDiagnostic(fallbackComputeStatus).status).toBe('degraded');
    expect(resolveSpatialCullingDiagnostic(500, fallbackComputeStatus, fallbackGpuStatus).status).toBe('degraded');
  });

  it('reports errors for failed initialization and worker crashes instead of hiding them behind fallback', () => {
    const failedComputeStatus: ComputeKernelRuntimeStatus = {
      ...healthyComputeStatus,
      wasmSpatialInitializationStatus: 'failed',
      wasmSpatialInitializationFailures: 1,
      workerActive: false,
      workerRuntimeFailures: 1,
    };
    const failedGpuStatus: HybridGpuRuntimeStatus = {
      ...healthyGpuStatus,
      renderFailures: 1,
      lastError: 'WebGL context lost',
    };

    expect(resolveComputeKernelDiagnostic(failedComputeStatus).status).toBe('error');
    expect(resolveSpatialCullingDiagnostic(500, failedComputeStatus, failedGpuStatus).status).toBe('error');
  });

  it('reports unavailable backends distinctly from fallback and keeps small scenes healthy while GPU is idle', () => {
    const unavailableComputeStatus: ComputeKernelRuntimeStatus = {
      ...healthyComputeStatus,
      spatialBackend: 'ts-default',
      wasmSupported: false,
      wasmSpatialActive: false,
      wasmSpatialInitializationStatus: 'unavailable',
      workerSupported: false,
      workerActive: false,
    };
    const unavailableGpuStatus: HybridGpuRuntimeStatus = {
      ...healthyGpuStatus,
      backend: 'svg-dom',
      backends: ['svg-dom'],
      allOperational: false,
    };
    const idleGpuStatus: HybridGpuRuntimeStatus = {
      ...healthyGpuStatus,
      active: false,
      activeInstances: 0,
      backend: null,
      backends: [],
      allOperational: false,
    };

    expect(resolveComputeKernelDiagnostic(unavailableComputeStatus).status).toBe('unavailable');
    expect(resolveSpatialCullingDiagnostic(500, unavailableComputeStatus, unavailableGpuStatus).status).toBe('unavailable');
    expect(resolveSpatialCullingDiagnostic(20, unavailableComputeStatus, idleGpuStatus).status).toBe('healthy');
  });

  it('shows fallback and unavailable as warning treatments, not error badges', () => {
    expect(getDiagnosticStatusLabel('degraded')).toBe('FALLBACK');
    expect(getDiagnosticStatusLabel('unavailable')).toBe('N/A');
    expect(getDiagnosticStatusTone('degraded')).toBe('warning');
    expect(getDiagnosticStatusTone('unavailable')).toBe('warning');
    expect(getDiagnosticStatusTone('error')).toBe('error');
  });
});

describe('P2-2 — Studio Scene Profiler & Project Health Diagnostics', () => {
  it('computes accurate structural metrics and cross-studio health checks for the interactive starter project', () => {
    const project = createInteractiveStarterProject('Health Check');
    const activePage = getActivePage(project);

    const health = analyzeProjectHealth(project, {
      activePageId: activePage.id,
      historyUndoCount: 3,
      historyRedoCount: 1,
    });

    expect(health.projectName).toBe('Health Check');
    expect(health.pageCount).toBe(1);
    expect(health.activePageNodeCount).toBe(activePage.document.nodes.length);
    expect(health.totalProjectNodes).toBe(activePage.document.nodes.length);
    expect(health.logicGraphCount).toBeGreaterThanOrEqual(1);
    expect(health.animationClipCount).toBeGreaterThanOrEqual(1);
    expect(health.historyUndoCount).toBe(3);
    expect(health.historyRedoCount).toBe(1);
    expect(health.spatialCullingActive).toBe(false);
    expect(health.nodeBreakdown.text).toBe(4);
    expect(health.nodeBreakdown.rect).toBe(1);
    expect(health.nodeBreakdown.ellipse).toBe(2);

    const schemaCheck = health.checks.find((check) => check.id === 'schema-validation');
    const logicCheck = health.checks.find((check) => check.id === 'node-logic-health');
    const motionCheck = health.checks.find((check) => check.id === 'motion-health');
    expect(schemaCheck?.status).toBe('healthy');
    expect(logicCheck?.status).toBe('healthy');
    expect(motionCheck?.status).toBe('healthy');
  });

  it('activates spatial culling diagnostics above threshold and measures deep hierarchy nesting', () => {
    const project = createInitialProject('Large Scene');
    const activePage = getActivePage(project);

    const outer = { ...createFrameNode(0, 0, 800, 600), id: 'frame-outer' };
    const mid = { ...createFrameNode(20, 20, 400, 300), id: 'frame-mid', parentId: 'frame-outer' };
    const leaf = { ...createRectNode(0), id: 'rect-leaf', parentId: 'frame-mid' };

    const extraRects = Array.from({ length: SPATIAL_CULLING_THRESHOLD + 10 }, (_, idx) => ({
      ...createRectNode(idx),
      id: `bulk-rect-${idx}`,
      x: (idx % 20) * 60,
      y: Math.floor(idx / 20) * 40,
      width: 48,
      height: 32,
    }));

    activePage.document.nodes = [outer, mid, leaf, ...extraRects];
    const health = analyzeProjectHealth(project);

    expect(health.spatialCullingActive).toBe(true);
    expect(health.maxNestingDepth).toBe(3);
    expect(health.nodeBreakdown.frame).toBe(2);
    expect(health.nodeBreakdown.rect).toBe(SPATIAL_CULLING_THRESHOLD + 11);
  });

  it('runs a non-destructive live scene profile across all 9 runtime engine stages', () => {
    const project = createInteractiveStarterProject('Profile Target');
    const profile = runLiveSceneProfile(project);

    expect(profile.stages).toHaveLength(9);
    expect(profile.stages.map((stage) => stage.id)).toEqual([
      'ast-view',
      'layer-tree',
      'auto-layout',
      'spatial-index',
      'gpu-scene-pack',
      'a11y-audit',
      'compile-html',
      'compile-react',
      'incremental-validation',
    ]);
    for (const stage of profile.stages) {
      expect(Number.isFinite(stage.durationMs)).toBe(true);
      expect(stage.durationMs).toBeGreaterThanOrEqual(0);
      expect(stage.detail.length).toBeGreaterThan(0);
    }
    expect(profile.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(['fast', 'moderate', 'heavy']).toContain(profile.rating);
  });
});
