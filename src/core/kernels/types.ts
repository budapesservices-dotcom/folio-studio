import type {
  BreakpointId,
  DesignNode,
  FolioDocument,
  FolioPage,
  FolioProject,
  PathNode,
} from '../document/types';
import type {
  PathfinderOperation,
  PathfinderOperationOptions,
  PlanarArrangement,
  PlanarFace,
} from '../document/vector';
import type { A11yAuditReport } from '../../engines/codegen/a11yAudit';

export type ComputeKernelBackend = 'ts-default' | 'wasm' | 'worker';

/**
 * Stable message contract shared by TypeScript, Worker and optional WASM kernels.
 * Bump only for incompatible envelope/payload semantics; .flop remains canonical.
 */
export const COMPUTE_KERNEL_PROTOCOL_VERSION = 1 as const;
export const COMPUTE_KERNEL_MESSAGE_OWNERSHIP = 'structured-clone' as const;

export type ComputeKernelErrorCode =
  | 'UNSUPPORTED_PROTOCOL'
  | 'UNSUPPORTED_REQUEST'
  | 'EXECUTION_FAILED';

export type ComputeKernelDispatchErrorCode =
  | ComputeKernelErrorCode
  | 'CANCELLED'
  | 'STALE_RESULT'
  | 'WORKER_TERMINATED';

export interface ComputeKernelRequestEnvelope {
  readonly protocolVersion: typeof COMPUTE_KERNEL_PROTOCOL_VERSION;
  readonly ownership: typeof COMPUTE_KERNEL_MESSAGE_OWNERSHIP;
  /** Correlation ID, unique for the lifetime of one ComputeWorkerClient. */
  readonly id: number;
  /** Optional caller revision echoed by the response for stale-result checks. */
  readonly revision?: number;
}

export interface ComputeKernelResponseEnvelope {
  readonly protocolVersion: typeof COMPUTE_KERNEL_PROTOCOL_VERSION;
  readonly ownership: typeof COMPUTE_KERNEL_MESSAGE_OWNERSHIP;
  readonly id: number;
  readonly revision?: number;
}

/**
 * Cancellation stops delivery/application of the result. A synchronous Worker
 * kernel already executing cannot be pre-empted until it yields back to its event loop.
 */
export interface ComputeKernelDispatchOptions {
  readonly revision?: number;
  readonly signal?: AbortSignal;
  /** Return false when the caller's input revision is no longer current. */
  readonly isCurrent?: () => boolean;
}

export interface SpatialBoundsEntry {
  readonly id: string;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly zIndex: number;
}

export interface SpatialQueryRect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * Flat, typed-array-friendly spatial index interface designed to drop in a
 * Rust -> WASM R-tree/BVH or linear-memory WASM AABB kernel behind the exact same contract.
 */
export interface SpatialIndexHandle {
  readonly count: number;
  queryRect(rect: SpatialQueryRect): string[];
  queryPoint(x: number, y: number, tolerance?: number): string[];
  querySnapCandidates(
    subjectRect: SpatialQueryRect,
    margin: number,
    excludeIds?: ReadonlySet<string>,
  ): string[];
  getBounds(id: string): SpatialBoundsEntry | undefined;
}

export interface SpatialIndexKernel {
  readonly backend: ComputeKernelBackend;
  buildIndex(entries: readonly SpatialBoundsEntry[], cellSize?: number): SpatialIndexHandle;
}

export interface VectorGeometryKernel {
  readonly backend: ComputeKernelBackend;
  applyPathfinder(
    nodes: readonly DesignNode[],
    operation: PathfinderOperation,
    resultId: string,
    options?: PathfinderOperationOptions,
  ): PathNode | null;
  booleanOp(
    nodes: readonly DesignNode[],
    operation: PathfinderOperation,
    resultId?: string,
    options?: PathfinderOperationOptions,
  ): PathNode | null;
  decomposeForShapeBuilder(nodes: readonly DesignNode[]): PlanarArrangement;
  hitTestFace(arrangement: PlanarArrangement, x: number, y: number): PlanarFace | null;
}

export interface LayoutComputeKernel {
  readonly backend: ComputeKernelBackend;
  computeAutoLayout(
    document: FolioDocument,
    activeBreakpoint?: BreakpointId,
  ): DesignNode[];
}

export interface A11yAuditKernel {
  readonly backend: ComputeKernelBackend;
  auditPage(project: FolioProject, page: FolioPage): A11yAuditReport;
}

export interface ComputeKernelRegistry {
  readonly spatial: SpatialIndexKernel;
  readonly vector: VectorGeometryKernel;
  readonly layout: LayoutComputeKernel;
  readonly a11y: A11yAuditKernel;
}

export interface ComputeKernelRuntimeStatus {
  readonly spatialBackend: ComputeKernelBackend;
  readonly vectorBackend: ComputeKernelBackend;
  readonly layoutBackend: ComputeKernelBackend;
  readonly a11yBackend: ComputeKernelBackend;
  readonly wasmSupported: boolean;
  readonly wasmSpatialActive: boolean;
  readonly wasmModuleBytes: number;
  readonly workerSupported: boolean;
  readonly workerActive: boolean;
  readonly workerInitializationAttempted: boolean;
  readonly workerInitializationFailed: boolean;
  readonly workerRuntimeFailures: number;
  readonly workerCompletedJobs: number;
  readonly wasmSpatialInitializationStatus: 'not-started' | 'initializing' | 'active' | 'failed' | 'unavailable';
  readonly wasmSpatialInitializationFailures: number;
  readonly workerFallbackJobs: number;
  readonly workerFailedJobs: number;
  readonly workerCancelledJobs: number;
  readonly workerStaleResultsDropped: number;
  readonly workerProtocolErrors: number;
}
