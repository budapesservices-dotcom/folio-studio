import type {
  ComponentDefinition,
  DesignNode,
  LogicGraph,
  LogicNode,
  LogicVariableDefinition,
} from '../../../core/document/types';
import { resolveLogicHoverPhase, summarizeSetLayerNode } from '../../../engines/prototype';

export function getLogicNodeSummary(
  node: LogicNode,
  astNodes: readonly DesignNode[],
  variables: readonly LogicVariableDefinition[],
  themes: readonly { id: string; name: string }[],
  animations: readonly { id: string; name: string }[] = [],
  pages: readonly { id: string; name: string; route: string }[] = [],
  components: readonly ComponentDefinition[] = [],
  graph?: LogicGraph | null,
): string {
  const findNodeName = (id: unknown) => {
    if (typeof id !== 'string' || !id) return 'Unbound layer';
    const direct = astNodes.find((item) => item.id === id);
    if (direct) return direct.name;
    const sepIdx = id.indexOf('__');
    if (sepIdx > 0) {
      return id.slice(sepIdx + 2);
    }
    return 'Missing layer';
  };
  const findTargetLabel = () => {
    if (node.data.targetMode === 'pipeline') {
      const childId = typeof node.data.pipelineChildId === 'string' ? node.data.pipelineChildId.trim() : '';
      return childId ? `Pipeline · ${findNodeName(childId)}` : 'Pipeline · Origin';
    }
    return findNodeName(node.data.targetNodeId);
  };
  const findVarName = (id: unknown) => {
    if (typeof id !== 'string' || !id) return 'Unbound variable';
    return variables.find((item) => item.id === id)?.name ?? 'Missing variable';
  };

  switch (node.type) {
    case 'source.element':
      return `${findNodeName(node.data.targetNodeId)} · ${String(node.data.property ?? 'value')}`;
    case 'source.context': {
      const kind = String(node.data.contextKind ?? 'page');
      if (kind === 'page') {
        const page = pages.find((p) => p.id === node.data.pageId);
        return page ? `Page · ${page.name}` : 'App · Active Page';
      }
      if (kind === 'theme') {
        const th = themes.find((t) => t.id === node.data.themeId);
        return th ? `Theme · ${th.name}` : 'App · Active Theme';
      }
      return `Context · ${kind}`;
    }
    case 'source.external':
      return `${String(node.data.sourceKind ?? 'api').toUpperCase()} · ${String(node.data.endpoint || node.data.collection || 'Unbound').slice(0, 24)}`;
    case 'source.page': {
      const pageId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
      const page = pages.find((p) => p.id === pageId);
      return page ? `${page.name} (${page.route})` : 'Select a page';
    }
    case 'source.component': {
      const compId = typeof node.data.componentId === 'string' ? node.data.componentId : '';
      const comp = components.find((c) => c.id === compId);
      return comp ? comp.name : 'Select a sent component';
    }
    case 'source.theme': {
      const themeId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
      return themes.find((t) => t.id === themeId)?.name ?? (themeId || 'Select a theme');
    }
    case 'event.on-click':
      return `${findNodeName(node.data.targetNodeId)} · ${String(node.data.mode ?? 'click')}`;
    case 'event.on-hover': {
      const phase = resolveLogicHoverPhase(node.data.phase);
      const phaseLabel = phase === 'both' ? 'Auto Restore' : phase === 'leave' ? 'Leave' : 'Enter';
      return `${findNodeName(node.data.targetNodeId)} · ${phaseLabel}`;
    }
    case 'event.on-input':
      return `${findNodeName(node.data.targetNodeId)} · ${String(node.data.mode ?? 'change')}`;
    case 'event.on-key-press':
      return `${String(node.data.keyCombo ?? 'Enter')} · ${String(node.data.phase ?? 'down')}`;
    case 'event.on-drag':
      return `${findNodeName(node.data.targetNodeId)} · ${String(node.data.phase ?? 'start')}`;
    case 'event.on-scroll-view':
      return `${String(node.data.mode ?? 'enter-view')}${node.data.targetNodeId ? ` · ${findNodeName(node.data.targetNodeId)}` : ''}`;
    case 'event.on-lifecycle':
      return `Lifecycle · ${String(node.data.trigger ?? 'page-load')}`;
    case 'event.on-page-load':
      return 'Page mount';
    case 'event.on-state-change':
    case 'state.get':
      return findVarName(node.data.variableId);
    case 'state.toggle':
      return typeof node.data.variableId === 'string' && node.data.variableId.trim() !== ''
        ? findVarName(node.data.variableId)
        : 'Private (bool)';
    case 'state.update': {
      const op = String(node.data.operation ?? 'set');
      if (op === 'increment') {
        const step = Number(node.data.step ?? 1);
        return `${findVarName(node.data.variableId)} ${step >= 0 ? '+' : ''}${step}`;
      }
      return `${findVarName(node.data.variableId)} · ${op}`;
    }
    case 'state.set':
      return `${findVarName(node.data.variableId)} = ${node.data.value === null || node.data.value === undefined ? 'input' : String(node.data.value)}`;
    case 'state.increment':
      return `${findVarName(node.data.variableId)} ${Number(node.data.step ?? 1) >= 0 ? '+' : ''}${String(node.data.step ?? 1)}`;
    case 'logic.branch': {
      const hasPipeRef = typeof node.data.pipelineRef === 'string' && node.data.pipelineRef.trim() !== '';
      return `Branch · ${String(node.data.mode ?? 'if-else')}${hasPipeRef ? ' · Pipeline' : ''}`;
    }
    case 'logic.condition':
      return node.data.mode === 'compare' || !node.data.mode
        ? `Left ${String(node.data.operator ?? '==')} Right`
        : `Condition · ${String(node.data.mode)}`;
    case 'logic.compare':
      return `Left ${String(node.data.operator ?? '==')} Right`;
    case 'logic.math':
      return `Math · ${String(node.data.operation ?? '+')}`;
    case 'logic.text':
      return node.data.mode === 'template' || !node.data.mode
        ? (String(node.data.template ?? '{{value}}').slice(0, 28) || 'Empty template')
        : `${String(node.data.mode)} (${String(node.data.currency ?? node.data.locale ?? '')})`;
    case 'logic.template':
      return String(node.data.template ?? '{{value}}').slice(0, 28) || 'Empty template';
    case 'logic.list':
      return `List · ${String(node.data.operation ?? 'filter')}`;
    case 'action.set-layer': {
      const multiSummary = summarizeSetLayerNode(
        node,
        (targetId) => astNodes.find((item) => item.id === targetId)?.name ?? targetId,
      );
      if (multiSummary) return multiSummary;
      const prop = String(node.data.property ?? 'text');
      const extra = prop === 'fill' ? ` ${String(node.data.fill ?? '')}` : prop === 'visible' ? ` ${String(node.data.visibleMode ?? 'toggle')}` : '';
      return `${findTargetLabel()} · ${prop}${extra}`;
    }
    case 'action.set-visible':
      return `${findTargetLabel()} · ${String(node.data.mode ?? 'toggle')}`;
    case 'action.set-text':
      return findTargetLabel();
    case 'action.set-fill':
      return `${findTargetLabel()} · ${String(node.data.fill ?? '')}`;
    case 'action.set-variant': {
      const rawTargetId = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
      const axisId = typeof node.data.axisId === 'string' ? node.data.axisId.trim() : '';
      const optionId = typeof node.data.optionId === 'string' ? node.data.optionId.trim() : '';
      const isComponentGraph = graph?.scope === 'component';
      const ownerComp = isComponentGraph && graph?.targetId
        ? components.find((c) => c.id === graph.targetId)
        : undefined;
      const directAst = rawTargetId ? astNodes.find((item) => item.id === rawTargetId) : undefined;
      const isSelfTarget = Boolean(
        isComponentGraph
        && (
          (node.data.targetMode !== 'pipeline' && (!rawTargetId || rawTargetId === graph?.targetId))
          || (node.data.targetMode === 'pipeline' && (!directAst || directAst.type !== 'component-instance'))
        ),
      );
      const targetComp = isSelfTarget
        ? ownerComp
        : directAst?.type === 'component-instance'
          ? components.find((c) => c.id === directAst.componentId)
          : undefined;
      const targetLabel = isSelfTarget
        ? 'This Component'
        : directAst?.type === 'component-instance'
          ? directAst.name
          : findTargetLabel();
      const axis = targetComp?.variants?.find((item) => item.id === axisId);
      const opt = axis?.options.find((item) => item.id === optionId);
      if (axis && opt) {
        return `${targetLabel} · ${axis.name} = ${opt.label}`;
      }
      if (axis) {
        return `${targetLabel} · ${axis.name}`;
      }
      return targetLabel;
    }
    case 'action.media-animation': {
      if (String(node.data.targetKind ?? 'animation') === 'state-machine') {
        const smAction = String(node.data.stateMachineAction ?? 'set-param');
        const paramId = typeof node.data.stateMachineParameterId === 'string' ? node.data.stateMachineParameterId : '';
        if (smAction === 'reset') return 'SM · Reset machine';
        if (smAction === 'fire-trigger') return `SM · Fire ${paramId || 'trigger'}`;
        const valStr = node.data.stateMachineValue !== undefined && node.data.stateMachineValue !== ''
          ? ` = ${String(node.data.stateMachineValue)}`
          : '';
        return `SM · Set ${paramId || 'param'}${valStr}`;
      }
      const clipId = typeof node.data.clipId === 'string' ? node.data.clipId : '';
      const name = animations.find((clip) => clip.id === clipId)?.name ?? (clipId || findTargetLabel());
      return `${String(node.data.command ?? 'play')} · ${name}`;
    }
    case 'action.navigate':
      return `${String(node.data.mode ?? 'internal')} · ${String(node.data.route ?? '/')}`;
    case 'action.overlay-toast':
      return `${String(node.data.mode ?? 'show-toast')}${node.data.mode === 'show-toast' ? ` · ${String(node.data.message ?? '').slice(0, 20)}` : ''}`;
    case 'action.system-form': {
      const act = String(node.data.action ?? 'set-theme');
      if (act === 'set-theme') {
        const themeId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
        return `Theme · ${themes.find((t) => t.id === themeId)?.name ?? (themeId || 'Select theme')}`;
      }
      return `System · ${act}`;
    }
    case 'action.set-theme': {
      const themeId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
      return themes.find((t) => t.id === themeId)?.name ?? (themeId || 'Unbound theme');
    }
    case 'action.play-animation': {
      const clipId = typeof node.data.clipId === 'string' ? node.data.clipId : '';
      return animations.find((clip) => clip.id === clipId)?.name ?? (clipId || 'Unbound clip');
    }
    case 'flow.delay':
      return `Wait ${String(node.data.duration ?? 300)}${String(node.data.unit ?? 'ms')}`;
    case 'flow.loop-timer':
      return node.data.mode === 'for-each'
        ? 'For Each item in list'
        : `${String(node.data.mode ?? 'interval')} · ${String(node.data.intervalMs ?? 1000)}ms`;
    case 'flow.control':
      return node.data.mode === 'parallel' ? 'Parallel / Wait All' : 'Sequence';
    case 'network.http':
      return `${String(node.data.method ?? 'GET')} ${String(node.data.url ?? '/api').slice(0, 22)}`;
    case 'network.json':
      return `${String(node.data.mode ?? 'get-field')}${node.data.path ? ` · ${String(node.data.path)}` : ''}`;
    case 'network.socket':
      return `${String(node.data.action ?? 'listen')} · #${String(node.data.channel ?? 'updates')}`;
    default:
      return node.type;
  }
}
