/**
 * Shared public and internal types/constants for Folio's headless prototype runtime.
 */

import type {
  LogicConnection,
  LogicFrame,
  LogicFrameCompiledStep,
  LogicGraph,
  LogicNode,
  LogicVariableValue,
} from '../../core/document/types';
import type { LayerPropertyTransitionSpec } from './layerTransition';
import type { PrototypeNodeOverride } from './overrideResolution';
import type { TransformVisualValues } from './transformValue';
import type { PipelineContext, PipelineStepOutput } from './pipeline';

export type { PrototypeNodeOverride };

/** Controls compatibility serialization performed by the per-frame Node Logic evaluator. */
export interface PrototypeRuntimeFrameOptions {
  /**
   * When false, supported TRS transforms are published through transformChannels only.
   * Defaults to true for existing callers that consume the CSS transform string directly.
   */
  readonly serializeTransformChannels?: boolean;
}

export type ActiveLayerTransition = LayerPropertyTransitionSpec & {
  readonly targetNodeId: string;
  readonly transformFromChannels?: TransformVisualValues;
  readonly transformToChannels?: TransformVisualValues;
};

export const MAX_LOGIC_EXECUTION_STEPS = 256;
export const HARD_MAX_EXECUTION_STEPS = 1024;

export type LogicNodeEventKind =
  | 'click'
  | 'double-click'
  | 'click-outside'
  | 'hover-enter'
  | 'hover-leave'
  | 'input'
  | 'input-change'
  | 'input-focus'
  | 'input-blur'
  | 'input-submit'
  | 'key-press'
  | 'key-down'
  | 'key-up'
  | 'drag'
  | 'drag-start'
  | 'drag-move'
  | 'drag-drop'
  | 'scroll-view'
  | 'enter-view'
  | 'leave-view'
  | 'page-scroll'
  | 'element-scroll';

export interface LogicExecutionTraceEntry {
  readonly step: number;
  readonly graphId: string;
  readonly nodeId: string;
  readonly nodeType: string;
  readonly detail: string;
  readonly originLayerId?: string | null;
  readonly payload?: PipelineStepOutput;
  readonly frameId?: string;
  readonly frameTitle?: string;
  readonly nestedSteps?: readonly LogicExecutionTraceEntry[];
}

export interface PrototypeToastNotice {
  readonly message: string;
  readonly tone: string;
}

export interface PrototypeStateMachineCommand {
  readonly scope: 'page' | 'component';
  readonly instanceId?: string;
  readonly machineId: string;
  readonly action: 'set-param' | 'fire-trigger' | 'reset';
  readonly parameterId?: string;
  readonly value?: unknown;
}

export interface PrototypeRuntimeSnapshot {
  readonly pageId: string;
  readonly activeRoute: string;
  readonly activeThemeId: string;
  readonly mounted: boolean;
  readonly stepCount: number;
  readonly variables: Readonly<Record<string, LogicVariableValue>>;
  readonly privateMemory: Readonly<Record<string, boolean>>;
  readonly nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  /** Explicit runtime overrides written directly by Set Layer / Set Variant actions (excludes derived master variant fallbacks). */
  readonly explicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly playedAnimations: readonly string[];
  readonly stateMachineCommands?: readonly PrototypeStateMachineCommand[];
  readonly toasts?: readonly PrototypeToastNotice[];
  readonly trace: readonly LogicExecutionTraceEntry[];
  readonly warnings: readonly string[];
}

export interface PrototypeStorageBucket {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  clear?(): void;
}

export interface PrototypeHttpProxyRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly authSecretRef?: string;
}

export interface PrototypeHttpProxyResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly contentType?: string;
  readonly data: unknown;
  readonly durationMs?: number;
  readonly error?: string;
}

export type PrototypeHttpProxyExecutor = (
  payload: PrototypeHttpProxyRequest,
) => Promise<PrototypeHttpProxyResponse>;

export interface PrototypeAuthContext {
  readonly isSignedIn?: boolean;
  readonly name?: string;
  readonly email?: string;
  readonly role?: string;
}

export interface PrototypeRuntimeOptions {
  pageId?: string;
  /** Optional master Component ID for simulating component-scoped Node Logic directly on Component Canvas. */
  componentId?: string;
  maxSteps?: number;
  urlParams?: Readonly<Record<string, string>>;
  storage?: {
    readonly local?: PrototypeStorageBucket;
    readonly session?: PrototypeStorageBucket;
  };
  httpProxyExecutor?: PrototypeHttpProxyExecutor;
  authContext?: PrototypeAuthContext;
}

export type LogicGlobalEventKind = 'pointer-move';

export interface PrototypeRuntime {
  /** Subscribe to snapshots produced by delayed event executions. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: PrototypeRuntimeSnapshot) => void): () => void;
  /** Cancel scheduled event work and release snapshot subscribers when the runtime is no longer used. */
  dispose(): void;
  mount(): PrototypeRuntimeSnapshot;
  mountAsync(): Promise<PrototypeRuntimeSnapshot>;
  dispatchNodeEvent(nodeId: string, event: LogicNodeEventKind, payload?: unknown): PrototypeRuntimeSnapshot;
  dispatchNodeEventAsync(
    nodeId: string,
    event: LogicNodeEventKind,
    payload?: unknown,
  ): Promise<PrototypeRuntimeSnapshot>;
  /** Dispatches viewport/global events that are not bound to a specific design layer. */
  dispatchGlobalEvent(event: LogicGlobalEventKind, payload?: unknown): PrototypeRuntimeSnapshot;
  dispatchGlobalEventAsync(event: LogicGlobalEventKind, payload?: unknown): Promise<PrototypeRuntimeSnapshot>;
  setVariable(variableId: string, value: LogicVariableValue): PrototypeRuntimeSnapshot;
  reset(): PrototypeRuntimeSnapshot;
  getSnapshot(): PrototypeRuntimeSnapshot;
  /** Returns active Set Layer property transitions triggered by the latest dispatch. */
  getActiveTransitions(): readonly ActiveLayerTransition[];
  /** Returns the longest active Set Layer transition duration (ms), or 0 if all are instant. */
  getMaxTransitionDurationMs(): number;
  /**
   * Evaluates interpolated node overrides at `elapsedMs`. A caller-owned output map may be
   * supplied for synchronous RAF playback; transition records are reused until the next call.
   */
  evaluateOverridesAtTime(
    elapsedMs: number,
    reusableFrameOverrides?: Record<string, PrototypeNodeOverride>,
    options?: PrototypeRuntimeFrameOptions,
  ): Record<string, PrototypeNodeOverride>;
}

export type ListRemoveMode = 'value' | 'index';

export interface BakedFrameNodeIndex {
  readonly frame: LogicFrame;
  readonly step: LogicFrameCompiledStep;
  readonly childSet: ReadonlySet<string>;
}

export interface IndexedGraph {
  readonly graph: LogicGraph;
  readonly nodesById: Map<string, LogicNode>;
  readonly outgoingBySource: Map<string, LogicConnection[]>;
  readonly incomingByTarget: Map<string, LogicConnection[]>;
  readonly bakedFrameByNodeId: Map<string, LogicFrame>;
  readonly compiledStepByNodeId: Map<string, BakedFrameNodeIndex>;
  readonly instanceId?: string;
}

export interface ExecutionQueueItem {
  readonly indexed: IndexedGraph;
  readonly nodeId: string;
  readonly outPortId?: string;
  readonly context: PipelineContext;
  readonly initialStepPayload?: PipelineStepOutput;
  /** Internal marker preventing a deferred event from being scheduled twice. */
  readonly eventScheduled?: boolean;
}

export interface PendingLiveHttpJob {
  readonly kind: 'network.http' | 'source.external';
  readonly indexed: IndexedGraph;
  readonly node: LogicNode;
  readonly ctx: PipelineContext;
  readonly request: PrototypeHttpProxyRequest;
}

export interface DispatchExecutionContext {
  steps: number;
  readonly transformedTargets: Set<string>;
  readonly initialTransformByTarget: Map<string, string>;
}

export interface CachedHttpResponse {
  readonly data: unknown;
  readonly status: number;
  readonly ok: boolean;
  readonly error?: string;
}

export interface CachedExternalData {
  readonly data: unknown[];
  readonly count: number;
  readonly status: number;
  readonly ok: boolean;
  readonly error?: string;
}

export interface RuntimeMemoryStorage {
  readonly local: Map<string, string>;
  readonly session: Map<string, string>;
}
