import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleComputeWorkerMessage } from '../src/core/kernels/compute.worker';
import {
  COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
  COMPUTE_KERNEL_PROTOCOL_VERSION,
} from '../src/core/kernels/types';
import { ComputeWorkerClient } from '../src/core/kernels/workerBridge';
import type { ComputeWorkerRequest } from '../src/core/kernels/compute.worker';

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

  it('restores the last accepted spatial snapshot before querying after a stale Worker sync', async () => {
    const workers: MockComputeWorker[] = [];

    class MockComputeWorker {
      onmessage: ((event: MessageEvent<any>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
      readonly posted: ComputeWorkerRequest[] = [];

      constructor(_url: string | URL, _options?: WorkerOptions) {
        workers.push(this);
      }

      postMessage(value: unknown): void {
        const request = value as ComputeWorkerRequest;
        this.posted.push(request);
        queueMicrotask(() => {
          const response = handleComputeWorkerMessage(request);
          this.onmessage?.({ data: response } as MessageEvent<any>);
        });
      }

      terminate(): void {}
    }

    vi.stubGlobal('Worker', MockComputeWorker);
    vi.stubGlobal('window', {});

    const client = new ComputeWorkerClient();
    const accepted = {
      id: 'accepted',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 0,
    };
    const stale = {
      id: 'stale',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 1,
    };

    await client.syncSpatialIndexAsync([accepted]);
    await expect(
      client.syncSpatialIndexAsync([stale], undefined, { isCurrent: () => false }),
    ).rejects.toMatchObject({ code: 'STALE_RESULT' });

    await expect(
      client.querySpatialRectAsync({ minX: 0, minY: 0, maxX: 20, maxY: 20 }),
    ).resolves.toEqual(['accepted']);

    expect(workers[0]?.posted.map((request) => request.type)).toEqual([
      'spatial.sync',
      'spatial.sync',
      'spatial.sync',
      'spatial.queryRect',
    ]);
    expect(workers[0]?.posted[2]).toMatchObject({
      type: 'spatial.sync',
      entries: [accepted],
    });
  });

  it('deduplicates concurrent spatial repairs before dependent queries', async () => {
    const workers: MockComputeWorker[] = [];

    class MockComputeWorker {
      onmessage: ((event: MessageEvent<any>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
      readonly posted: ComputeWorkerRequest[] = [];

      constructor(_url: string | URL, _options?: WorkerOptions) {
        workers.push(this);
      }

      postMessage(value: unknown): void {
        const request = value as ComputeWorkerRequest;
        this.posted.push(request);
        queueMicrotask(() => {
          const response = handleComputeWorkerMessage(request);
          this.onmessage?.({ data: response } as MessageEvent<any>);
        });
      }

      terminate(): void {}
    }

    vi.stubGlobal('Worker', MockComputeWorker);
    vi.stubGlobal('window', {});

    const client = new ComputeKernelClient();
    const accepted = {
      id: 'accepted-for-concurrent-repair',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 0,
    };
    const stale = {
      id: 'stale-before-concurrent-repair',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 1,
    };

    await client.syncSpatialIndexAsync([accepted]);
    await expect(
      client.syncSpatialIndexAsync([stale], undefined, { isCurrent: () => false }),
    ).rejects.toMatchObject({ code: 'STALE_RESULT' });

    const firstQuery = client.querySpatialRectAsync({
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
    });
    const secondQuery = client.querySpatialRectAsync({
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
    });

    await expect(Promise.all([firstQuery, secondQuery])).resolves.toEqual([
      ['accepted-for-concurrent-repair'],
      ['accepted-for-concurrent-repair'],
    ]);

    const posted = workers[0]?.posted ?? [];
    expect(posted.map((request) => request.type)).toEqual([
      'spatial.sync',
      'spatial.sync',
      'spatial.sync',
      'spatial.queryRect',
      'spatial.queryRect',
    ]);
    expect(posted[2]).toMatchObject({
      type: 'spatial.sync',
      entries: [accepted],
    });
    expect(posted.filter((request) => request.type === 'spatial.sync')).toHaveLength(3);
  });

  it('clears stale Worker state when falling back without a previously accepted snapshot', async () => {
    const workers: MockComputeWorker[] = [];

    class MockComputeWorker {
      onmessage: ((event: MessageEvent<any>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent<any>) => void) | null = null;

      constructor(_url: string | URL, _options?: WorkerOptions) {
        workers.push(this);
      }

      postMessage(value: unknown): void {
        const request = value as ComputeWorkerRequest;
        queueMicrotask(() => {
          const response = handleComputeWorkerMessage(request);
          this.onmessage?.({ data: response } as MessageEvent<any>);
        });
      }

      terminate(): void {}

      fail(): void {
        this.onerror?.({} as ErrorEvent);
      }
    }

    vi.stubGlobal('Worker', MockComputeWorker);
    vi.stubGlobal('window', {});

    const client = new ComputeWorkerClient();
    const stale = {
      id: 'stale-before-first-commit',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 0,
    };

    await expect(
      client.syncSpatialIndexAsync([stale], undefined, { isCurrent: () => false }),
    ).rejects.toMatchObject({ code: 'STALE_RESULT' });

    const worker = workers[0];
    if (!worker) throw new Error('Expected the compute Worker mock to be constructed.');
    worker.fail();

    await expect(
      client.querySpatialRectAsync({ minX: 0, minY: 0, maxX: 20, maxY: 20 }),
    ).resolves.toEqual([]);
    expect(client.getStats()).toMatchObject({
      workerActive: false,
      fallbackJobs: 1,
      staleResultsDropped: 1,
    });
  });

  it('restores the last accepted spatial snapshot before querying after an aborted Worker sync', async () => {
    const workers: MockComputeWorker[] = [];

    class MockComputeWorker {
      onmessage: ((event: MessageEvent<any>) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
      readonly posted: ComputeWorkerRequest[] = [];

      constructor(_url: string | URL, _options?: WorkerOptions) {
        workers.push(this);
      }

      postMessage(value: unknown): void {
        const request = value as ComputeWorkerRequest;
        this.posted.push(request);
        queueMicrotask(() => {
          const response = handleComputeWorkerMessage(request);
          this.onmessage?.({ data: response } as MessageEvent<any>);
        });
      }

      terminate(): void {}
    }

    vi.stubGlobal('Worker', MockComputeWorker);
    vi.stubGlobal('window', {});

    const client = new ComputeWorkerClient();
    const accepted = {
      id: 'accepted-before-abort',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 0,
    };
    const aborted = {
      id: 'aborted-update',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 1,
    };

    await client.syncSpatialIndexAsync([accepted]);

    const controller = new AbortController();
    const abortedSync = client.syncSpatialIndexAsync([aborted], undefined, {
      signal: controller.signal,
    });
    const abortedAssertion = expect(abortedSync).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    controller.abort();

    const query = client.querySpatialRectAsync({
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
    });
    await abortedAssertion;
    await expect(query).resolves.toEqual(['accepted-before-abort']);

    expect(workers[0]?.posted.map((request) => request.type)).toEqual([
      'spatial.sync',
      'spatial.sync',
      'spatial.sync',
      'spatial.queryRect',
    ]);
    expect(workers[0]?.posted[2]).toMatchObject({
      type: 'spatial.sync',
      entries: [accepted],
    });
    expect(client.getStats().cancelledJobs).toBe(1);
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

  it('restores the last accepted spatial snapshot after a stale local TypeScript sync', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('window', undefined);

    const client = new ComputeWorkerClient();
    const accepted = {
      id: 'local-accepted',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 0,
    };
    const stale = {
      id: 'local-stale',
      minX: 0,
      minY: 0,
      maxX: 20,
      maxY: 20,
      zIndex: 1,
    };

    await client.syncSpatialIndexAsync([accepted]);
    await expect(
      client.syncSpatialIndexAsync([stale], undefined, { isCurrent: () => false }),
    ).rejects.toMatchObject({ code: 'STALE_RESULT' });

    await expect(
      client.querySpatialRectAsync({ minX: 0, minY: 0, maxX: 20, maxY: 20 }),
    ).resolves.toEqual(['local-accepted']);
    expect(client.getStats()).toMatchObject({
      workerActive: false,
      fallbackJobs: 3,
      staleResultsDropped: 1,
    });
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
