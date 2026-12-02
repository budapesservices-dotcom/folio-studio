import type { Dispatch, StateUpdater } from 'preact/hooks';
import type {
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  DesignThemeDefinition,
  FolioPage,
  LogicGraph,
  LogicNode,
  LogicVariableDefinition,
} from '../../../../core/document/types';
import type {
  PipelineOriginRef,
  PipelineTargetMode,
  UpstreamOutputOption,
} from '../../../../engines/prototype';
import type { NodeLogicInspectorTab } from '../../nodeLogicTypes';

export interface NodeLogicNodeFieldsProps {
  node: LogicNode;
  graph: LogicGraph | null;
  scopedAstNodes: readonly DesignNode[];
  availableVariables: readonly LogicVariableDefinition[];
  components: readonly ComponentDefinition[];
  pages: readonly FolioPage[];
  themes: readonly DesignThemeDefinition[];
  animations: readonly AnimationClip[];
  stateMachines?: readonly AnimationStateMachine[];
  onChangeTab: (tab: NodeLogicInspectorTab) => void;
  onUpdateNodeData: (nodeId: string, patch: Record<string, string | number | boolean | null>) => void;
  onToggleComponentNodeLogic?: (component: ComponentDefinition, enabled?: boolean) => void;
  activeTransformPreviewNodeId?: string | null;
  onToggleTransformPreview?: (logicNodeId: string | null) => void;
}

export interface LiveProxyTestState {
  readonly nodeId: string;
  readonly loading: boolean;
  readonly status?: number;
  readonly ok?: boolean;
  readonly durationMs?: number;
  readonly preview?: string;
  readonly error?: string;
  readonly authMode?: 'session-token' | 'server-secret' | 'none';
}

export interface NodeLogicFieldContext extends NodeLogicNodeFieldsProps {
  readonly targetNodeId: string;
  readonly variableId: string;
  readonly targetMode: PipelineTargetMode;
  readonly pipelineChildId: string;
  readonly astNodesById: ReadonlyMap<string, DesignNode>;
  readonly componentsById: ReadonlyMap<string, ComponentDefinition>;
  readonly upstreamOrigins: readonly PipelineOriginRef[];
  readonly upstreamOutputs: readonly UpstreamOutputOption[];
  readonly textNodes: readonly DesignNode[];
  readonly fillableNodes: readonly DesignNode[];
  readonly instanceNodes: readonly ComponentInstanceNode[];
  readonly transformModeByNodeId: Record<string, 'visual' | 'css'>;
  readonly setTransformModeByNodeId: Dispatch<StateUpdater<Record<string, 'visual' | 'css'>>>;
  readonly collapsedSetLayerTargets: Record<string, boolean>;
  readonly setCollapsedSetLayerTargets: Dispatch<StateUpdater<Record<string, boolean>>>;
  readonly collapsedSetLayerProps: Record<string, boolean>;
  readonly setCollapsedSetLayerProps: Dispatch<StateUpdater<Record<string, boolean>>>;
  readonly liveTestState: LiveProxyTestState | null;
  readonly runLiveProxyTest: (
    rawUrl: string,
    method: string,
    body?: string,
    useAuth?: boolean,
  ) => Promise<void>;
}
