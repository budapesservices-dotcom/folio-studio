/**
 * Inline source binding picker rendered inside source.* logic node cards.
 */

import type {
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioPage,
  LogicGraph,
  LogicNode,
} from '../../core/document/types';
import {
  getUsedSourceReferenceIds,
  isSourceLogicNodeType,
  updateNodeDataInGraph,
} from './nodeLogicGraphHelpers';

export interface NodeLogicInlineSourcePickerProps {
  readonly activeGraph: LogicGraph;
  readonly node: LogicNode;
  readonly pages: readonly FolioPage[];
  readonly components: readonly ComponentDefinition[];
  readonly scopedAstNodes: readonly DesignNode[];
  readonly themes: DesignTokenCollection['themes'];
  readonly onCommitGraphUpdate: (nextGraph: LogicGraph, description: string) => void;
}

export function NodeLogicInlineSourcePicker({
  activeGraph,
  node,
  pages,
  components,
  scopedAstNodes,
  themes,
  onCommitGraphUpdate,
}: NodeLogicInlineSourcePickerProps) {
  if (!isSourceLogicNodeType(node.type)) return null;

  if (node.type === 'source.page') {
    const currentPageId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
    const usedIds = getUsedSourceReferenceIds(activeGraph, 'source.page', node.id);
    return (
      <div
        class="nl-node-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <select
          class="nl-node-select"
          aria-label="Select page for Page node"
          value={currentPageId}
          onChange={(event) => {
            onCommitGraphUpdate(
              updateNodeDataInGraph(activeGraph, node.id, { pageId: event.currentTarget.value }),
              'Bind Page node',
            );
          }}
        >
          <option value="">Select page…</option>
          {pages.map((page) => {
            const isUsed = usedIds.has(page.id);
            return (
              <option key={page.id} value={page.id} disabled={isUsed}>
                {page.name} ({page.route}){isUsed ? ' — In graph' : ''}
              </option>
            );
          })}
        </select>
      </div>
    );
  }

  if (node.type === 'source.component') {
    const currentComponentId = typeof node.data.componentId === 'string' ? node.data.componentId : '';
    const usedIds = getUsedSourceReferenceIds(activeGraph, 'source.component', node.id);
    const enabledComponents = components.filter(
      (comp) => comp.nodeLogicEnabled || comp.id === currentComponentId,
    );
    return (
      <div
        class="nl-node-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <select
          class="nl-node-select"
          aria-label="Select component for Component node"
          value={currentComponentId}
          onChange={(event) => {
            onCommitGraphUpdate(
              updateNodeDataInGraph(activeGraph, node.id, { componentId: event.currentTarget.value }),
              'Bind Component node',
            );
          }}
        >
          <option value="">
            {enabledComponents.length === 0 ? 'Send component to Node…' : 'Select component…'}
          </option>
          {enabledComponents.map((comp) => {
            const isUsed = usedIds.has(comp.id);
            const suffix = !comp.nodeLogicEnabled
              ? ' — Disabled'
              : isUsed
                ? ' — In graph'
                : '';
            return (
              <option key={comp.id} value={comp.id} disabled={isUsed}>
                {comp.name}{suffix}
              </option>
            );
          })}
        </select>
      </div>
    );
  }

  if (node.type === 'source.element') {
    const currentTargetId = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId : '';
    const usedIds = getUsedSourceReferenceIds(activeGraph, 'source.element', node.id);
    return (
      <div
        class="nl-node-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <select
          class="nl-node-select"
          aria-label="Select canvas layer for Element / Layer node"
          value={currentTargetId}
          onChange={(event) => {
            onCommitGraphUpdate(
              updateNodeDataInGraph(activeGraph, node.id, { targetNodeId: event.currentTarget.value }),
              'Bind Element / Layer node',
            );
          }}
        >
          <option value="">Select layer…</option>
          {scopedAstNodes.map((ast) => {
            const isUsed = usedIds.has(ast.id);
            return (
              <option key={ast.id} value={ast.id} disabled={isUsed}>
                {ast.name} ({ast.type}){isUsed ? ' — In graph' : ''}
              </option>
            );
          })}
        </select>
      </div>
    );
  }

  if (node.type === 'source.context') {
    const contextKind = typeof node.data.contextKind === 'string' ? node.data.contextKind : 'page';
    return (
      <div
        class="nl-node-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <select
          class="nl-node-select"
          aria-label="Select context kind for App / Context node"
          value={contextKind}
          onChange={(event) => {
            onCommitGraphUpdate(
              updateNodeDataInGraph(activeGraph, node.id, { contextKind: event.currentTarget.value }),
              'Change App / Context source',
            );
          }}
        >
          <option value="page">Context: Page</option>
          <option value="theme">Context: Theme</option>
          <option value="url-params">Context: URL / Params</option>
          <option value="viewport">Context: Viewport</option>
          <option value="user-auth">Context: User / Auth</option>
        </select>
      </div>
    );
  }

  if (node.type === 'source.external') {
    const sourceKind = node.data.sourceKind === 'cms' ? 'cms' : 'api';
    return (
      <div
        class="nl-node-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <select
          class="nl-node-select"
          aria-label="Select external provider for External Data node"
          value={sourceKind}
          onChange={(event) => {
            onCommitGraphUpdate(
              updateNodeDataInGraph(activeGraph, node.id, { sourceKind: event.currentTarget.value }),
              'Change External Data provider',
            );
          }}
        >
          <option value="api">API: {String(node.data.endpoint || '/items').slice(0, 18)}</option>
          <option value="cms">CMS: {String(node.data.collection || 'collection').slice(0, 18)}</option>
        </select>
      </div>
    );
  }

  const currentThemeId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
  const usedIds = getUsedSourceReferenceIds(activeGraph, 'source.theme', node.id);
  return (
    <div
      class="nl-node-picker"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <select
        class="nl-node-select"
        aria-label="Select theme for Theme node"
        value={currentThemeId}
        onChange={(event) => {
          onCommitGraphUpdate(
            updateNodeDataInGraph(activeGraph, node.id, { themeId: event.currentTarget.value }),
            'Bind Theme node',
          );
        }}
      >
        <option value="">Select theme…</option>
        {themes.map((theme) => {
          const isUsed = usedIds.has(theme.id);
          return (
            <option key={theme.id} value={theme.id} disabled={isUsed}>
              {theme.name}{isUsed ? ' — In graph' : ''}
            </option>
          );
        })}
      </select>
    </div>
  );
}
