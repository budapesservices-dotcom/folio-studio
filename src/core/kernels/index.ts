import {
  applyPathfinderOperation,
  decomposeNodesForShapeBuilder,
  hitTestPlanarFace,
} from '../document/vector';
import { computeAutoLayoutNodes } from '../../engines/layout/autoLayout';
import { auditPageAccessibility } from '../../engines/codegen/a11yAudit';
import { defaultSpatialIndexKernel } from './spatialIndex';
import {
  WASM_SPATIAL_MODULE_BYTES,
  createWasmSpatialIndexKernelAsync,
  getWasmSpatialKernelRuntimeStatus,
  isWebAssemblySupported,
} from './wasmSpatialKernel';
import { warmupWasmGeometryKernelAsync } from './wasmGeometryKernel';
import { getComputeWorkerClient } from './workerBridge';
import type {
  A11yAuditKernel,
  ComputeKernelRegistry,
  ComputeKernelRuntimeStatus,
  LayoutComputeKernel,
  VectorGeometryKernel,
} from './types';

export const defaultVectorGeometryKernel: VectorGeometryKernel = {
  backend: 'ts-default',
  applyPathfinder(nodes, operation, resultId, options) {
    return applyPathfinderOperation(nodes, operation, resultId, options);
  },
  booleanOp(nodes, operation, resultId = 'pathfinder-result', options) {
    return applyPathfinderOperation(nodes, operation, resultId, options);
  },
  decomposeForShapeBuilder(nodes) {
    return decomposeNodesForShapeBuilder(nodes).arrangement;
  },
  hitTestFace(arrangement, x, y) {
    return hitTestPlanarFace(arrangement, { x, y });
  },
};

export const defaultLayoutComputeKernel: LayoutComputeKernel = {
  backend: 'ts-default',
  computeAutoLayout(document, activeBreakpoint) {
    return computeAutoLayoutNodes(document.nodes, { breakpoint: activeBreakpoint });
  },
};

export const defaultA11yAuditKernel: A11yAuditKernel = {
  backend: 'ts-default',
  auditPage(project, page) {
    return auditPageAccessibility(project, page);
  },
};

const DEFAULT_KERNELS: ComputeKernelRegistry = Object.freeze({
  spatial: defaultSpatialIndexKernel,
  vector: defaultVectorGeometryKernel,
  layout: defaultLayoutComputeKernel,
  a11y: defaultA11yAuditKernel,
});

let activeKernels: ComputeKernelRegistry = DEFAULT_KERNELS;

/**
 * Returns the active compute kernel suite (default optimized TypeScript,
 * upgradeable at runtime to Folio's embedded WASM & Web Worker compute kernels).
 */
export function getComputeKernels(): ComputeKernelRegistry {
  return activeKernels;
}

export function registerComputeKernel(partial: Partial<ComputeKernelRegistry>): ComputeKernelRegistry {
  activeKernels = Object.freeze({
    spatial: partial.spatial ?? activeKernels.spatial,
    vector: partial.vector ?? activeKernels.vector,
    layout: partial.layout ?? activeKernels.layout,
    a11y: partial.a11y ?? activeKernels.a11y,
  });
  return activeKernels;
}

export function resetComputeKernels(): ComputeKernelRegistry {
  activeKernels = DEFAULT_KERNELS;
  return activeKernels;
}

/**
 * Compiles and activates Folio's embedded WebAssembly spatial AABB kernel and
 * warms up the off-main-thread Compute Web Worker in browser environments.
 */
export async function bootMonsterComputeKernels(): Promise<ComputeKernelRuntimeStatus> {
  const [wasmSpatial] = await Promise.all([
    createWasmSpatialIndexKernelAsync(),
    warmupWasmGeometryKernelAsync(),
  ]);
  if (wasmSpatial) {
    registerComputeKernel({ spatial: wasmSpatial });
  }
  getComputeWorkerClient().warmup();
  return getComputeKernelRuntimeStatus();
}

export function getComputeKernelRuntimeStatus(): ComputeKernelRuntimeStatus {
  const workerStats = getComputeWorkerClient().getStats();
  const wasmSpatialStatus = getWasmSpatialKernelRuntimeStatus();
  return {
    spatialBackend: activeKernels.spatial.backend,
    vectorBackend: activeKernels.vector.backend,
    layoutBackend: activeKernels.layout.backend,
    a11yBackend: activeKernels.a11y.backend,
    wasmSupported: isWebAssemblySupported(),
    wasmSpatialActive: activeKernels.spatial.backend === 'wasm',
    wasmModuleBytes: WASM_SPATIAL_MODULE_BYTES.byteLength,
    wasmSpatialInitializationStatus: wasmSpatialStatus.initializationStatus,
    wasmSpatialInitializationFailures: wasmSpatialStatus.initializationFailures,
    workerSupported: workerStats.workerSupported,
    workerActive: workerStats.workerActive,
    workerInitializationAttempted: workerStats.workerInitializationAttempted,
    workerInitializationFailed: workerStats.workerInitializationFailed,
    workerRuntimeFailures: workerStats.workerRuntimeFailures,
    workerCompletedJobs: workerStats.workerCompletedJobs,
    workerFallbackJobs: workerStats.fallbackJobs,
    workerFailedJobs: workerStats.failedJobs,
    workerCancelledJobs: workerStats.cancelledJobs,
    workerStaleResultsDropped: workerStats.staleResultsDropped,
    workerProtocolErrors: workerStats.protocolErrors,
  };
}

export { FlatGridSpatialIndex, defaultSpatialIndexKernel } from './spatialIndex';
export {
  WASM_SPATIAL_MODULE_BYTES,
  WasmAcceleratedSpatialIndex,
  createWasmSpatialIndexKernel,
  createWasmSpatialIndexKernelAsync,
  isWebAssemblySupported,
  type WasmSpatialRuntimeStats,
} from './wasmSpatialKernel';
export {
  WASM_GEOMETRY_MODULE_BYTES,
  findOverlappingSegmentPairsWasm,
  warmupWasmGeometryKernelAsync,
  type WasmSweepResult,
} from './wasmGeometryKernel';
export { ComputeWorkerClient, getComputeWorkerClient, type ComputeWorkerStats } from './workerBridge';
export {
  NATIVE_ENGINE_CONTRACT_VERSION,
  NATIVE_ENGINE_IR_SCHEMA_VERSION,
  negotiateNativeEngine,
  validateNativeEngineBufferDescriptor,
} from './nativeEngineContract';
export type {
  NativeEngineBufferDescriptor,
  NativeEngineBufferElementType,
  NativeEngineBufferIssue,
  NativeEngineBufferLifetime,
  NativeEngineBufferOwnership,
  NativeEngineBufferValidationResult,
  NativeEngineCapability,
  NativeEngineDescriptor,
  NativeEngineIrCoordinateMetadata,
  NativeEngineIrEnvelope,
  NativeEngineMemoryLimits,
  NativeEngineMessageOwnership,
  NativeEngineNegotiationIssue,
  NativeEngineNegotiationIssueCode,
  NativeEngineNegotiationResult,
  NativeEngineRequirements,
  NativeEngineTransport,
} from './nativeEngineContract';
export {
  COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
  COMPUTE_KERNEL_PROTOCOL_VERSION,
} from './types';
export type {
  A11yAuditKernel,
  ComputeKernelBackend,
  ComputeKernelDispatchErrorCode,
  ComputeKernelDispatchOptions,
  ComputeKernelErrorCode,
  ComputeKernelRegistry,
  ComputeKernelRequestEnvelope,
  ComputeKernelResponseEnvelope,
  ComputeKernelRuntimeStatus,
  LayoutComputeKernel,
  SpatialBoundsEntry,
  SpatialIndexHandle,
  SpatialIndexKernel,
  SpatialQueryRect,
  VectorGeometryKernel,
} from './types';
