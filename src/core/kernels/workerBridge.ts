import type {
  BreakpointId,
  DesignNode,
  DesignTokenCollection,
  FolioPage,
  FolioProject,
  PathNode,
} from '../document/types';
import type {
  PathfinderOperation,
  PathfinderOperationOptions,
  PlanarArrangement,
} from '../document/vector';
import type { A11yAuditReport } from '../../engines/codegen/a11yAudit';
import {
  COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
  COMPUTE_KERNEL_PROTOCOL_VERSION,
} from './types';
import type {
  ComputeKernelDispatchErrorCode,
  ComputeKernelDispatchOptions,
  ComputeKernelRequestEnvelope,
  SpatialBoundsEntry,
  SpatialQueryRect,
} from './types';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from './compute.worker';

let localWorkerHandlerPromise:
  | Promise<typeof import('./compute.worker').handleComputeWorkerMessage>
  | null = null;

function loadLocalWorkerHandler(): Promise<
  typeof import('./compute.worker').handleComputeWorkerMessage
> {
  if (!localWorkerHandlerPromise) {
    localWorkerHandlerPromise = import('./compute.worker').then(
      (mod) => mod.handleComputeWorkerMessage,
    );
  }
  return localWorkerHandlerPromise;
}

interface PendingJob {
  readonly request: ComputeWorkerRequest;
  readonly resolve: (response: ComputeWorkerResponse) => void;
  readonly reject: (reason: Error) => void;
  readonly options: ComputeKernelDispatchOptions;
  settled: boolean;
  abortListener?: () => void;
  workerSpatialSyncTracked: boolean;
}

export interface ComputeWorkerStats {
  readonly workerSupported: boolean;
  readonly workerActive: boolean;
  readonly workerInitializationAttempted: boolean;
  readonly workerInitializationFailed: boolean;
  readonly workerRuntimeFailures: number;
  readonly workerCompletedJobs: number;
  readonly completedJobs: number;
  readonly lastDurationMs: number;
  readonly fallbackJobs: number;
  readonly failedJobs: number;
  readonly cancelledJobs: number;
  readonly staleResultsDropped: number;
  readonly protocolErrors: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type ComputeWorkerRequestPayload = DistributiveOmit<
  ComputeWorkerRequest,
  keyof ComputeKernelRequestEnvelope
>;

export class ComputeKernelDispatchError extends Error {
  constructor(
    readonly code: ComputeKernelDispatchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ComputeKernelDispatchError';
  }
}

/**
 * Typed async bridge to FOLIO's Dedicated Compute Worker.
 *
 * Contract guarantees:
 * - All messages use the versioned, structured-clone protocol.
 * - Revision/signal checks prevent stale or cancelled results being delivered.
 * - Worker transport failures replay pending work through the TypeScript kernel.
 * - Spatial fallback rehydrates the last successfully committed spatial snapshot.
 *
 * AbortSignal cancels result delivery, not a synchronous kernel already executing.
 */
export class ComputeWorkerClient {
  private worker: Worker | null = null;
  private workerInitAttempted = false;
  private workerInitializationFailed = false;
  private workerRuntimeFailures = 0;
  private workerCompletedJobs = 0;
  private nextRequestId = 1;
  private pending = new Map<number, PendingJob>();
  private completedJobs = 0;
  private lastDurationMs = 0;
  private fallbackJobs = 0;
  private failedJobs = 0;
  private cancelledJobs = 0;
  private staleResultsDropped = 0;
  private protocolErrors = 0;
  private localFallbackQueue: Promise<void> = Promise.resolve();
  private lastSpatialSyncRequest: ComputeWorkerRequest | null = null;
  private localSpatialSyncRequestId: number | null = null;
  private localSpatialIndexNeedsResync = false;
  private workerSpatialIndexNeedsResync = false;
  private pendingWorkerSpatialSyncs = 0;
  private spatialSyncWaiters = new Set<() => void>();
  private spatialRepairPromise: Promise<void> | null = null;

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.workerInitAttempted) return null;
    if (typeof Worker === 'undefined' || typeof window === 'undefined') {
      return null;
    }
    this.workerInitAttempted = true;
    try {
      const worker = new Worker(new URL('./compute.worker.ts', import.meta.url), {
        type: 'module',
        name: 'folio-compute-kernels',
      });
      worker.onmessage = (event: MessageEvent<ComputeWorkerResponse>) => {
        this.handleWorkerResponse(event.data);
      };
      worker.onerror = () => {
        this.recoverWorker();
      };
      worker.onmessageerror = () => {
        this.recoverWorker();
      };
      this.worker = worker;
      return worker;
    } catch {
      this.worker = null;
      this.workerInitializationFailed = true;
      return null;
    }
  }

  private responseMatchesRequest(
    response: ComputeWorkerResponse,
    request: ComputeWorkerRequest,
  ): boolean {
    return response.protocolVersion === COMPUTE_KERNEL_PROTOCOL_VERSION
      && response.ownership === COMPUTE_KERNEL_MESSAGE_OWNERSHIP
      && response.id === request.id
      && response.revision === request.revision;
  }

  private finishWorkerSpatialSync(job: PendingJob): void {
    if (!job.workerSpatialSyncTracked) return;
    job.workerSpatialSyncTracked = false;
    this.pendingWorkerSpatialSyncs = Math.max(0, this.pendingWorkerSpatialSyncs - 1);
    if (this.pendingWorkerSpatialSyncs === 0) {
      const waiters = Array.from(this.spatialSyncWaiters);
      this.spatialSyncWaiters.clear();
      for (const resolve of waiters) resolve();
    }
  }

  private waitForPendingWorkerSpatialSyncs(): Promise<void> {
    if (this.pendingWorkerSpatialSyncs === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.spatialSyncWaiters.add(resolve);
    });
  }

  /**
   * Spatial sync mutates state inside the Worker even when its result is
   * later discarded. Drain earlier syncs, then restore the last accepted
   * snapshot before allowing a dependent query to run.
   */
  private prepareSpatialQuery(): Promise<void> | null {
    if (
      this.pendingWorkerSpatialSyncs === 0 &&
      (!this.worker || !this.workerSpatialIndexNeedsResync)
    ) {
      return null;
    }
    if (this.spatialRepairPromise) return this.spatialRepairPromise;

    const repairPromise = (async () => {
      while (this.pendingWorkerSpatialSyncs > 0) {
        await this.waitForPendingWorkerSpatialSyncs();
      }

      if (!this.worker || !this.workerSpatialIndexNeedsResync) return;

      const snapshot = this.lastSpatialSyncRequest?.type === 'spatial.sync'
        ? this.lastSpatialSyncRequest
        : null;
      const response = await this.dispatch({
        type: 'spatial.sync',
        entries: snapshot?.entries ?? [],
        cellSize: snapshot?.cellSize,
      });
      if (!response.ok) {
        throw new ComputeKernelDispatchError(response.errorCode, response.error);
      }

      // If the repair itself fell back locally, the Worker is still unsafe.
      // Retire it so all subsequent spatial work uses the coherent TS fallback.
      if (this.workerSpatialIndexNeedsResync && this.worker) {
        this.recoverWorker();
      }
    })();

    this.spatialRepairPromise = repairPromise;
    void repairPromise.then(
      () => {
        if (this.spatialRepairPromise === repairPromise) this.spatialRepairPromise = null;
      },
      () => {
        if (this.spatialRepairPromise === repairPromise) this.spatialRepairPromise = null;
      },
    );
    return repairPromise;
  }

  private cleanupJob(job: PendingJob): void {
    if (job.abortListener && job.options.signal) {
      job.options.signal.removeEventListener('abort', job.abortListener);
    }
    job.abortListener = undefined;
  }

  private rejectJob(job: PendingJob, error: Error): void {
    if (job.settled) return;
    job.settled = true;
    this.cleanupJob(job);
    job.reject(error);
  }

  private resolveJob(job: PendingJob, response: ComputeWorkerResponse): void {
    if (job.settled) return;
    job.settled = true;
    this.cleanupJob(job);
    job.resolve(response);
  }

  private settleResponse(
    job: PendingJob,
    response: ComputeWorkerResponse,
    executedLocally: boolean,
  ): void {
    if (job.settled) return;

    if (job.options.signal?.aborted) {
      this.cancelledJobs += 1;
      if (job.request.type === 'spatial.sync') {
        if (executedLocally) this.localSpatialIndexNeedsResync = true;
        else this.workerSpatialIndexNeedsResync = true;
      }
      this.rejectJob(
        job,
        new ComputeKernelDispatchError('CANCELLED', 'Compute kernel request was cancelled.'),
      );
      return;
    }

    if (job.options.isCurrent && !job.options.isCurrent()) {
      this.staleResultsDropped += 1;
      if (job.request.type === 'spatial.sync') {
        if (executedLocally) this.localSpatialIndexNeedsResync = true;
        else this.workerSpatialIndexNeedsResync = true;
      }
      this.rejectJob(
        job,
        new ComputeKernelDispatchError(
          'STALE_RESULT',
          'Compute kernel result was discarded because its input revision is no longer current.',
        ),
      );
      return;
    }

    if (response.ok) {
      this.completedJobs += 1;
      if (!executedLocally) this.workerCompletedJobs += 1;
      this.lastDurationMs = response.durationMs;
      if (job.request.type === 'spatial.sync') {
        this.lastSpatialSyncRequest = job.request;
        this.localSpatialSyncRequestId = executedLocally ? job.request.id : null;
        if (executedLocally) this.localSpatialIndexNeedsResync = false;
        else this.workerSpatialIndexNeedsResync = false;
      }
    } else {
      this.failedJobs += 1;
      if (job.request.type === 'spatial.sync' && !executedLocally) {
        this.workerSpatialIndexNeedsResync = true;
      }
    }

    this.resolveJob(job, response);
  }

  private enqueueLocalFallback(job: PendingJob): void {
    if (job.settled) return;
    this.fallbackJobs += 1;

    const execute = async (): Promise<void> => {
      if (job.settled) return;
      try {
        const handleComputeWorkerMessage = await loadLocalWorkerHandler();
        if (job.settled) return;

        // The local TypeScript kernel is stateful too. Rebuild the last
        // accepted snapshot (or an empty index) before replaying a query when
        // a local sync was discarded after execution or its snapshot is stale.
        const spatialSnapshot = this.lastSpatialSyncRequest?.type === 'spatial.sync'
          ? this.lastSpatialSyncRequest
          : null;
        if (
          job.request.type !== 'spatial.sync' &&
          (
            this.localSpatialIndexNeedsResync
            || (spatialSnapshot && this.localSpatialSyncRequestId !== spatialSnapshot.id)
          )
        ) {
          const restoreRequest: ComputeWorkerRequest = spatialSnapshot ?? {
            protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
            ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
            id: this.nextRequestId++,
            type: 'spatial.sync',
            entries: [],
          };
          const syncResult = handleComputeWorkerMessage(restoreRequest);
          if (!syncResult.ok) {
            throw new ComputeKernelDispatchError(syncResult.errorCode, syncResult.error);
          }
          this.localSpatialSyncRequestId = spatialSnapshot?.id ?? null;
          this.localSpatialIndexNeedsResync = false;
        }

        const response = handleComputeWorkerMessage(job.request);
        this.settleResponse(job, response, true);
      } catch (error) {
        this.failedJobs += 1;
        this.rejectJob(
          job,
          error instanceof Error ? error : new Error('Local compute fallback failed.'),
        );
      }
    };

    const queued = this.localFallbackQueue.then(execute, execute);
    this.localFallbackQueue = queued.then(
      () => undefined,
      () => undefined,
    );
  }

  private handleWorkerResponse(response: ComputeWorkerResponse): void {
    const job = this.pending.get(response?.id);
    if (!job) return;
    this.pending.delete(response.id);
    if (job.request.type === 'spatial.sync') {
      this.finishWorkerSpatialSync(job);
      if (job.settled) {
        this.workerSpatialIndexNeedsResync = true;
        return;
      }
    }

    if (!this.responseMatchesRequest(response, job.request)) {
      if (job.request.type === 'spatial.sync') this.workerSpatialIndexNeedsResync = true;
      this.protocolErrors += 1;
      this.enqueueLocalFallback(job);
      return;
    }

    if (!response.ok && response.errorCode === 'UNSUPPORTED_PROTOCOL') {
      this.protocolErrors += 1;
      if (job.request.type === 'spatial.sync') this.workerSpatialIndexNeedsResync = true;
      this.enqueueLocalFallback(job);
      return;
    }

    this.settleResponse(job, response, false);
  }

  private recoverWorker(): void {
    if (!this.worker) return;
    const pendingJobs = Array.from(this.pending.values());
    const workerSpatialStateMayBeDirty = this.workerSpatialIndexNeedsResync
      || pendingJobs.some((job) => job.request.type === 'spatial.sync');
    this.pending.clear();
    this.workerSpatialIndexNeedsResync = false;
    if (workerSpatialStateMayBeDirty) this.localSpatialIndexNeedsResync = true;
    for (const job of pendingJobs) this.finishWorkerSpatialSync(job);

    const failedWorker = this.worker;
    this.worker = null;
    this.workerInitAttempted = true;
    this.workerRuntimeFailures += 1;
    failedWorker.terminate();

    // Preserve request order so a pending spatial.sync is replayed before
    // subsequent queries that depend on it.
    for (const job of pendingJobs) {
      this.enqueueLocalFallback(job);
    }
  }

  getStats(): ComputeWorkerStats {
    return {
      workerSupported: typeof Worker !== 'undefined' && typeof window !== 'undefined',
      workerActive: this.worker !== null,
      workerInitializationAttempted: this.workerInitAttempted,
      workerInitializationFailed: this.workerInitializationFailed,
      workerRuntimeFailures: this.workerRuntimeFailures,
      workerCompletedJobs: this.workerCompletedJobs,
      completedJobs: this.completedJobs,
      lastDurationMs: this.lastDurationMs,
      fallbackJobs: this.fallbackJobs,
      failedJobs: this.failedJobs,
      cancelledJobs: this.cancelledJobs,
      staleResultsDropped: this.staleResultsDropped,
      protocolErrors: this.protocolErrors,
    };
  }

  /** Eagerly warms up the background Worker in browser environments. */
  warmup(): boolean {
    return this.ensureWorker() !== null;
  }

  private dispatch(
    requestWithoutEnvelope: ComputeWorkerRequestPayload,
    options: ComputeKernelDispatchOptions = {},
  ): Promise<ComputeWorkerResponse> {
    const id = this.nextRequestId++;
    const request = {
      ...requestWithoutEnvelope,
      protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      id,
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
    } as ComputeWorkerRequest;

    if (options.signal?.aborted) {
      this.cancelledJobs += 1;
      return Promise.reject(
        new ComputeKernelDispatchError('CANCELLED', 'Compute kernel request was cancelled.'),
      );
    }

    return new Promise<ComputeWorkerResponse>((resolve, reject) => {
      const job: PendingJob = {
        request,
        resolve,
        reject,
        options,
        settled: false,
        workerSpatialSyncTracked: false,
      };

      if (options.signal) {
        job.abortListener = () => {
          if (job.workerSpatialSyncTracked) {
            this.workerSpatialIndexNeedsResync = true;
          } else {
            this.pending.delete(id);
          }
          this.cancelledJobs += 1;
          this.rejectJob(
            job,
            new ComputeKernelDispatchError('CANCELLED', 'Compute kernel request was cancelled.'),
          );
        };
        options.signal.addEventListener('abort', job.abortListener, { once: true });
        if (options.signal.aborted) {
          job.abortListener();
          return;
        }
      }

      const worker = this.ensureWorker();
      if (!worker) {
        this.enqueueLocalFallback(job);
        return;
      }

      this.pending.set(id, job);
      if (request.type === 'spatial.sync') {
        job.workerSpatialSyncTracked = true;
        this.pendingWorkerSpatialSyncs += 1;
      }
      try {
        worker.postMessage(request);
      } catch {
        this.pending.delete(id);
        this.finishWorkerSpatialSync(job);
        if (request.type === 'spatial.sync') this.workerSpatialIndexNeedsResync = true;
        this.enqueueLocalFallback(job);
      }
    });
  }

  async syncSpatialIndexAsync(
    entries: readonly SpatialBoundsEntry[],
    cellSize?: number,
    options: ComputeKernelDispatchOptions = {},
  ): Promise<{ count: number; indexedCount: number; wasmActive: boolean; durationMs: number }> {
    const res = await this.dispatch({ type: 'spatial.sync', entries, cellSize }, options);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    const payload = res.payload as { count: number; indexedCount: number; wasmActive: boolean };
    return { ...payload, durationMs: res.durationMs };
  }

  async querySpatialRectAsync(
    rect: SpatialQueryRect,
    options: ComputeKernelDispatchOptions = {},
  ): Promise<string[]> {
    const spatialPreparation = this.prepareSpatialQuery();
    if (spatialPreparation) await spatialPreparation;
    const res = await this.dispatch({ type: 'spatial.queryRect', rect }, options);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { ids: string[] }).ids;
  }

  async querySnapCandidatesAsync(
    rect: SpatialQueryRect,
    margin: number,
    excludeIds?: readonly string[],
    options: ComputeKernelDispatchOptions = {},
  ): Promise<string[]> {
    const spatialPreparation = this.prepareSpatialQuery();
    if (spatialPreparation) await spatialPreparation;
    const res = await this.dispatch({ type: 'spatial.querySnap', rect, margin, excludeIds }, options);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { ids: string[] }).ids;
  }

  async applyPathfinderAsync(
    nodes: readonly DesignNode[],
    operation: PathfinderOperation,
    resultId: string,
    options?: PathfinderOperationOptions,
    dispatchOptions: ComputeKernelDispatchOptions = {},
  ): Promise<PathNode | null> {
    const res = await this.dispatch({
      type: 'vector.pathfinder',
      nodes,
      operation,
      resultId,
      ...(options?.colorBlendMode ? { colorBlendMode: options.colorBlendMode } : {}),
    }, dispatchOptions);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { node: PathNode | null }).node;
  }

  async decomposeShapeBuilderAsync(
    nodes: readonly DesignNode[],
    options: ComputeKernelDispatchOptions = {},
  ): Promise<PlanarArrangement> {
    const res = await this.dispatch({ type: 'vector.shapeBuilder', nodes }, options);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { arrangement: PlanarArrangement }).arrangement;
  }

  async computeAutoLayoutAsync(
    nodes: readonly DesignNode[],
    options: {
      breakpoint?: BreakpointId;
      tokens?: DesignTokenCollection;
      canvasWidth?: number;
    } = {},
    dispatchOptions: ComputeKernelDispatchOptions = {},
  ): Promise<DesignNode[]> {
    const res = await this.dispatch({
      type: 'layout.autoLayout',
      nodes,
      breakpoint: options.breakpoint,
      tokens: options.tokens,
      canvasWidth: options.canvasWidth,
    }, dispatchOptions);
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { nodes: DesignNode[] }).nodes;
  }

  async auditAccessibilityAsync(
    project: FolioProject,
    pageOrId: FolioPage | string,
    themeId?: string,
    options: ComputeKernelDispatchOptions = {},
  ): Promise<A11yAuditReport> {
    const res = await this.dispatch(
      typeof pageOrId === 'string'
        ? { type: 'a11y.audit', project, pageId: pageOrId, themeId }
        : { type: 'a11y.audit', project, page: pageOrId, themeId },
      options,
    );
    if (!res.ok) throw new ComputeKernelDispatchError(res.errorCode, res.error);
    return (res.payload as { report: A11yAuditReport }).report;
  }

  terminate(): void {
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();

    const pendingJobs = Array.from(this.pending.values());
    const workerSpatialStateMayBeDirty = this.workerSpatialIndexNeedsResync
      || pendingJobs.some((job) => job.request.type === 'spatial.sync');
    this.pending.clear();
    this.workerSpatialIndexNeedsResync = false;
    if (workerSpatialStateMayBeDirty) this.localSpatialIndexNeedsResync = true;
    for (const job of pendingJobs) {
      this.finishWorkerSpatialSync(job);
      this.rejectJob(
        job,
        new ComputeKernelDispatchError(
          'WORKER_TERMINATED',
          'Compute worker was terminated before the request completed.',
        ),
      );
    }
  }

  dispose(): void {
    this.terminate();
  }
}

let singletonClient: ComputeWorkerClient | null = null;

export function getComputeWorkerClient(): ComputeWorkerClient {
  if (!singletonClient) {
    singletonClient = new ComputeWorkerClient();
  }
  return singletonClient;
}
