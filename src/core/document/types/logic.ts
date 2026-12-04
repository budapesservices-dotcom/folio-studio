/** Typed values supported by Folio Node Logic variables and data ports. */
export type LogicValueType = 'string' | 'number' | 'boolean' | 'list' | 'object';
export type LogicVariableValue = string | number | boolean | readonly unknown[] | Readonly<Record<string, unknown>>;
export type LogicVariableScope = 'local' | 'global';
export type LogicVariablePersist = 'none' | 'local' | 'session';

/** Declared graph-scoped or project-scoped variable for Node Logic. */
export interface LogicVariableDefinition {
  /** Stable internal variable ID independent of editable display name. */
  id: string;
  name: string;
  valueType: LogicValueType;
  initialValue: LogicVariableValue;
  description?: string;
  scope?: LogicVariableScope;
  persist?: LogicVariablePersist;
  computed?: boolean;
  computedExpression?: string;
}

/**
 * Project/graph-level network defaults used by HTTP Request and Realtime Socket nodes.
 * Stores only an environment/secret key reference (`authSecretRef`, e.g. `API_TOKEN`),
 * never raw tokens or credentials in `.flop` files or exported bundles.
 */
export interface LogicNetworkSettings {
  baseUrl: string;
  globalHeaders: string;
  authSecretRef: string;
}

/** Versioned node graph contract for the Folio Node Logic engine (.flop v2 compatible). */
export interface LogicNode {
  id: string;
  type: string;
  x: number;
  y: number;
  data: Record<string, string | number | boolean | null>;
}

export interface LogicConnection {
  id: string;
  sourceNodeId: string;
  sourcePortId: string;
  targetNodeId: string;
  targetPortId: string;
}

export interface LogicFrameBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LogicFrameExposedInput {
  portId: string;
  targetNodeId: string;
  targetPort: string;
  label: string;
  kind: 'exec' | 'data';
  dataType?: string;
}

export interface LogicFrameExposedOutput {
  portId: string;
  sourceNodeId: string;
  sourcePort: string;
  label: string;
  kind: 'exec' | 'data';
  dataType?: string;
}

export type LogicFrameExposedParamType = 'string' | 'number' | 'boolean' | 'color' | 'select';

export interface LogicFrameExposedParam {
  paramId: string;
  nodeId: string;
  field: string;
  label: string;
  type: LogicFrameExposedParamType;
}

export interface LogicFrameCompiledEdge {
  targetNodeId: string;
  targetPort: string;
}

export interface LogicFrameCompiledDataInput {
  sourceNodeId: string;
  sourcePort: string;
}

export interface LogicFrameCompiledStep {
  nodeId: string;
  order: number;
  nextByPort: Record<string, LogicFrameCompiledEdge[]>;
  dataInputs: Record<string, LogicFrameCompiledDataInput>;
  externalExitsByPort: Record<string, string[]>;
}

export interface LogicFrameCompiledPlan {
  version: 1;
  internalNodeIds: string[];
  entryRoutes: Record<string, { targetNodeId: string; targetPort: string }>;
  steps: LogicFrameCompiledStep[];
}

export interface LogicFrameBakedData {
  exposedInputs: LogicFrameExposedInput[];
  exposedOutputs: LogicFrameExposedOutput[];
  compiledPlan: LogicFrameCompiledPlan;
  exposedParams: LogicFrameExposedParam[];
  bakedAt?: string;
}

/** Smart Logic Frame grouping visual nodes and supporting Function Baking (.flop v2 compatible). */
export interface LogicFrame {
  id: string;
  title: string;
  color: string;
  bounds: LogicFrameBounds;
  childNodeIds: string[];
  isBaked: boolean;
  /** Pinned editable parameters preserved across unbake/bake transitions. */
  exposedParams?: LogicFrameExposedParam[];
  bakedData?: LogicFrameBakedData;
}

/** Reusable baked Smart Logic Frame preset persisted inside `.flop` v2 or local studio presets. */
export interface LogicFramePreset {
  id: string;
  name: string;
  description?: string;
  color: string;
  createdAt: string;
  frame: LogicFrame;
  nodes: LogicNode[];
  connections: LogicConnection[];
}

export interface LogicGraph {
  id: string;
  name: string;
  scope: 'project' | 'page' | 'component';
  targetId: string | null;
  /** Optional typed variables declared for this graph (omitted in legacy .flop v2 files). */
  variables?: LogicVariableDefinition[];
  /** Optional network settings (Base URL, Global Headers, Auth Token) for Network nodes. */
  networkSettings?: LogicNetworkSettings;
  /** Optional Smart Logic Frames (visual grouping & baked function blocks). */
  frames?: LogicFrame[];
  nodes: LogicNode[];
  connections: LogicConnection[];
  createdAt: string;
  updatedAt: string;
}
