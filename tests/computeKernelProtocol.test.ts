import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleComputeWorkerMessage } from '../src/core/kernels/compute.worker';
import {
  COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
  COMPUTE_KERNEL_PROTOCOL_VERSION,
} from '../src/core/kernels/types';
import { ComputeWorkerClient } from '../src/core/kernels/workerBridge';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from '../src/core/kernels/compute.worker';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FOLIO Compute Kernel Protocol v1', () => {
  it('echoes protocol, structured-clone ownership, correlation ID, and revision', () => {
    const request: ComputeWorkerRequest = {
      protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      id: 41,
      revision: 9,
      type: 'spatial.sync',
      entries: [],
    };

    const response = handleComputeWorkerMessage(request);

    expect(response).toMatchObject({
      protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      id: 41,
      revision: 9,
      ok: true,
    });
  });

  it('rejects unsupported protocol versions with a typed failure', () => {
    const request = {
      protocolVersion: 99,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      id: 42,
      type: 'spatial.sync',
      entries: [],
    } as unknown as ComputeWorkerRequest;

    const response = handleComputeWorkerMessage(request);

    expect(response).toMatchObject({
      protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      id: 42,
      ok: false,
      errorCode: 'UNSUPPORTED_PROTOCOL',
    });
  });

  it('replays the last spatial snapshot through TypeScript after a Worker crash', async () => {
    const workers: MockComputeWorker[] = [];

    class MockComputeWorker {
      onmessage: ((event: MessageEvent<any>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
      readonly posted: ComputeWorkerRequest[] = [];

      constructor(_url: string | URL, _options?: WorkerOptions) {
        workers.push(this);
      }

      postMessage(request: unknown): void {
        this.posted.push(request as ComputeWorkerRequest);
      }

      terminate(): void {}

      fail(): void {
        this.onerror?.({} as ErrorEvent);
      }
    }

    vi.stubGlobal('Worker', MockComputeWorker);
    vi.stubGlobal('window', {});

    const client = new ComputeWorkerClient();
    const syncPromise = client.syncSpatialIndexAsync([
      { id: 'hero', minX: 10, minY: 10, maxX: 40, maxY: 40, zIndex: 0 },
      { id: 'platform', minX: 100, minY: 100, maxX: 220, maxY: 140, zIndex: 1 },
    ], 64);

    const worker = workers[0];
    if (!worker) throw new Error('Expected the compute Worker mock to be constructed.');
    expect(worker.posted[0]).toMatchObject({
      protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
      ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
      type: 'spatial.sync',
    });

    worker.fail();

    await expect(syncPromise).resolves.toMatchObject({ count: 2, indexedCount: 2 });
    await expect(
      client.querySpatialRectAsync({ minX: 90, minY: 90, maxX: 230, maxY: 150 }),
    ).resolves.toEqual(['platform']);

    expect(client.getStats()).toMatchObject({
      workerActive: false,
      fallbackJobs: 2,
      completedJobs: 2,
      failedJobs: 0,
    });
  });

  it('drops results whose source revision is no longer current', async () => {
    const client = new ComputeWorkerClient();

    await expect(
      client.querySpatialRectAsync(
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { revision: 12, isCurrent: () => false },
      ),
    ).rejects.toMatchObject({
      name: 'ComputeKernelDispatchError',
      code: 'STALE_RESULT',
    });

    expect(client.getStats().staleResultsDropped).toBe(1);
  });

  it('rejects an already-cancelled request before dispatch', async () => {
    const client = new ComputeWorkerClient();
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.querySpatialRectAsync(
        { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({
      name: 'ComputeKernelDispatchError',
      code: 'CANCELLED',
    });

    expect(client.getStats().cancelledJobs).toBe(1);
  });
});
