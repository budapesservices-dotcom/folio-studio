/**
 * Folio Dedicated Compute Web Worker.
 *
 * Heavy CPU kernels run off the main UI thread. The message boundary is
 * versioned and uses structured-clone ownership: project data is copied to
 * the receiver; no caller-owned buffer is transferred or detached.
 */
import type {
  BreakpointId,
  DesignNode,
  DesignTokenCollection,
  FolioPage,
  FolioProject,
  PathNode,
} from '../document/types';
import { getActivePage } from '../document/project';
import {
  applyPathfinderOperation,
  decomposeNodesForShapeBuilder,
  type PathfinderOperation,
  type PlanarArrangement,
  type ShapeColorBlendMode,
} from '../document/vector';
import { computeAutoLayoutNodes } from '../../engines/layout/autoLayout';
import { auditPageAccessibility, type A11yAuditReport } from '../../engines/codegen/a11yAudit';
import { FlatGridSpatialIndex } from './spatialIndex';
import { createWasmSpatialIndexKernel } from './wasmSpatialKernel';
import {
  COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
  COMPUTE_KERNEL_PROTOCOL_VERSION,
} from './types';
import type {
  ComputeKernelErrorCode,
  ComputeKernelRequestEnvelope,
  ComputeKernelResponseEnvelope,
  SpatialBoundsEntry,
  SpatialIndexHandle,
  SpatialQueryRect,
} from './types';

type LegacyLocalComputeWorkerRequestEnvelope = {
  /** Compatibility for direct in-process callers; WorkerBridge always sends v1. */
  readonly id: number;
  readonly revision?: number;
  readonly protocolVersion?: undefined;
  readonly ownership?: undefined;
};

export type ComputeWorkerRequest = (ComputeKernelRequestEnvelope | LegacyLocalComputeWorkerRequestEnvelope) & (
  | {
      readonly type: 'spatial.sync';
      readonly entries: readonly SpatialBoundsEntry[];
      readonly cellSize?: number;
    }
  | {
      readonly type: 'spatial.queryRect';
      readonly rect: SpatialQueryRect;
    }
  | {
      readonly type: 'spatial.querySnap';
      readonly rect: SpatialQueryRect;
      readonly margin: number;
      readonly excludeIds?: readonly string[];
    }
  | {
      readonly type: 'vector.pathfinder';
      readonly nodes: readonly DesignNode[];
      readonly operation: PathfinderOperation;
      readonly resultId: string;
      readonly colorBlendMode?: ShapeColorBlendMode;
    }
  | {
      readonly type: 'vector.shapeBuilder';
      readonly nodes: readonly DesignNode[];
    }
  | {
      readonly type: 'layout.autoLayout';
      readonly nodes: readonly DesignNode[];
      readonly breakpoint?: BreakpointId;
      readonly tokens?: DesignTokenCollection;
      readonly canvasWidth?: number;
    }
  | {
      readonly type: 'a11y.audit';
      readonly project: FolioProject;
      readonly page?: FolioPage;
      readonly pageId?: string;
      readonly themeId?: string;
    }
);

type ComputeWorkerSuccessPayload =
  | { readonly count: number; readonly indexedCount: number; readonly wasmActive: boolean }
  | { readonly ids: string[] }
  | { readonly node: PathNode | null }
  | { readonly arrangement: PlanarArrangement }
  | { readonly nodes: DesignNode[] }
  | { readonly report: A11yAuditReport };

export type ComputeWorkerResponse = ComputeKernelResponseEnvelope & (
  | {
      readonly ok: true;
      readonly durationMs: number;
      readonly backend: 'wasm' | 'worker';
      readonly payload: ComputeWorkerSuccessPayload;
    }
  | {
      readonly ok: false;
      readonly durationMs: number;
      readonly backend: 'worker';
      readonly errorCode: ComputeKernelErrorCode;
      readonly error: string;
    }
);

function buildResponseEnvelope(request: ComputeWorkerRequest): ComputeKernelResponseEnvelope {
  return {
    protocolVersion: COMPUTE_KERNEL_PROTOCOL_VERSION,
    ownership: COMPUTE_KERNEL_MESSAGE_OWNERSHIP,
    id: Number.isSafeInteger(request?.id) ? request.id : -1,
    ...(Number.isFinite(request?.revision) ? { revision: request.revision } : {}),
  };
}

const wasmKernel = createWasmSpatialIndexKernel();
let activeSpatialIndex: SpatialIndexHandle = wasmKernel
  ? wasmKernel.buildIndex([])
  : new FlatGridSpatialIndex([]);

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function createFailureResponse(
  request: ComputeWorkerRequest,
  startedAt: number,
  errorCode: ComputeKernelErrorCode,
  error: string,
): ComputeWorkerResponse {
  return {
    ...buildResponseEnvelope(request),
    ok: false,
    durationMs: Math.max(0, nowMs() - startedAt),
    backend: 'worker',
    errorCode,
    error,
  };
}

export function handleComputeWorkerMessage(request: ComputeWorkerRequest): ComputeWorkerResponse {
  const start = nowMs();
  const hasProtocolMetadata =
    request?.protocolVersion !== undefined || request?.ownership !== undefined;
  if (
    hasProtocolMetadata &&
    (
      request?.protocolVersion !== COMPUTE_KERNEL_PROTOCOL_VERSION ||
      request?.ownership !== COMPUTE_KERNEL_MESSAGE_OWNERSHIP
    )
  ) {
    return createFailureResponse(
      request,
      start,
      'UNSUPPORTED_PROTOCOL',
      'Compute kernel protocol version or ownership mode is not supported.',
    );
  }
  try {
    switch (request.type) {
      case 'spatial.sync': {
        activeSpatialIndex = wasmKernel
          ? wasmKernel.buildIndex(request.entries, request.cellSize)
          : new FlatGridSpatialIndex(request.entries, request.cellSize);
        const count = activeSpatialIndex.count;
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: wasmKernel ? 'wasm' : 'worker',
          payload: { count, indexedCount: count, wasmActive: Boolean(wasmKernel) },
        };
      }
      case 'spatial.queryRect': {
        const ids = activeSpatialIndex.queryRect(request.rect);
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: wasmKernel ? 'wasm' : 'worker',
          payload: { ids },
        };
      }
      case 'spatial.querySnap': {
        const exclude = request.excludeIds ? new Set(request.excludeIds) : undefined;
        const ids = activeSpatialIndex.querySnapCandidates(request.rect, request.margin, exclude);
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: wasmKernel ? 'wasm' : 'worker',
          payload: { ids },
        };
      }
      case 'vector.pathfinder': {
        const node = applyPathfinderOperation(
          request.nodes,
          request.operation,
          request.resultId,
          request.colorBlendMode ? { colorBlendMode: request.colorBlendMode } : undefined,
        );
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: 'worker',
          payload: { node },
        };
      }
      case 'vector.shapeBuilder': {
        const { arrangement } = decomposeNodesForShapeBuilder(request.nodes);
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: 'worker',
          payload: { arrangement },
        };
      }
      case 'layout.autoLayout': {
        const nodes = computeAutoLayoutNodes(request.nodes, {
          breakpoint: request.breakpoint,
          tokens: request.tokens,
          canvasWidth: request.canvasWidth,
        });
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: 'worker',
          payload: { nodes },
        };
      }
      case 'a11y.audit': {
        const targetPage =
          request.page
          ?? (request.pageId
            ? request.project.pages.find((p) => p.id === request.pageId)
            : undefined)
          ?? getActivePage(request.project);
        const report = auditPageAccessibility(request.project, targetPage, request.themeId);
        return {
          ...buildResponseEnvelope(request),
          ok: true,
          durationMs: nowMs() - start,
          backend: 'worker',
          payload: { report },
        };
      }
      default: {
        const unknownType = String((request as { type?: unknown })?.type ?? 'unknown');
        return createFailureResponse(
          request as ComputeWorkerRequest,
          start,
          'UNSUPPORTED_REQUEST',
          `Unsupported compute worker request type: "${unknownType}".`,
        );
      }
    }
  } catch (error) {
    return createFailureResponse(
      request,
      start,
      'EXECUTION_FAILED',
      error instanceof Error ? error.message : 'Compute worker execution failed.',
    );
  }
}

// Wire listener only when running inside a real DedicatedWorkerGlobalScope
const workerScope = typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function'
  && typeof window === 'undefined'
  ? (self as unknown as {
      onmessage: ((event: MessageEvent<ComputeWorkerRequest>) => void) | null;
      postMessage: (message: ComputeWorkerResponse) => void;
    })
  : null;

if (workerScope) {
  workerScope.onmessage = (event) => {
    const response = handleComputeWorkerMessage(event.data);
    workerScope.postMessage(response);
  };
}
