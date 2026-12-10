/**
 * Context menu item builder for NodeLogicWorkspace stage and node right-click menus.
 */

import type { LogicGraph } from '../../core/document/types';
import {
  getLogicNodeDefinition,
  type BuiltInLogicNodeType,
} from '../../engines/prototype';
import {
  addNodeToGraph,
  removeNodeFromGraph,
} from './nodeLogicGraphHelpers';
import type { StageContextMenuState } from './nodeLogicWorkspaceTypes';
import type { StudioContextMenuItem } from './StudioContextMenu';

export interface BuildNodeLogicContextMenuItemsArgs {
  readonly stageContextMenu: StageContextMenuState;
  readonly activeGraph: LogicGraph | null;
  readonly commitGraphUpdate: (nextGraph: LogicGraph, description: string) => void;
  readonly setSelectedNodeId: (nodeId: string | null) => void;
  readonly setSelectedNodeIds: (updater: string[] | ((prev: string[]) => string[])) => void;
  readonly handleCreateOrWrapFrame: () => void;
  readonly handleAddNodeFromPalette: (type: BuiltInLogicNodeType) => void;
  readonly handleAutoArrange: () => void;
  readonly handleFitView: () => void;
  readonly handleResetZoom: () => void;
}

export function buildNodeLogicContextMenuItems({
  stageContextMenu,
  activeGraph,
  commitGraphUpdate,
  setSelectedNodeId,
  setSelectedNodeIds,
  handleCreateOrWrapFrame,
  handleAddNodeFromPalette,
  handleAutoArrange,
  handleFitView,
  handleResetZoom,
}: BuildNodeLogicContextMenuItemsArgs): StudioContextMenuItem[] {
  const items: StudioContextMenuItem[] = [];
  const hitNode = stageContextMenu.nodeId && activeGraph
    ? activeGraph.nodes.find((n) => n.id === stageContextMenu.nodeId) ?? null
    : null;
  if (hitNode && activeGraph) {
    const def = getLogicNodeDefinition(hitNode.type);
    items.push({ kind: 'header', id: 'hdr-node', label: def?.label ?? hitNode.type });
    items.push({
      kind: 'item',
      id: 'wrap-frame',
      label: 'Wrap in Logic Frame',
      shortcut: ['Mod', 'G'],
      onSelect: handleCreateOrWrapFrame,
    });
    items.push({
      kind: 'item',
      id: 'dup-node',
      label: 'Duplicate Logic Node',
      onSelect: () => {
        const { graph: nextGraph, node: cloned } = addNodeToGraph(
          activeGraph,
          hitNode.type as BuiltInLogicNodeType,
          { x: Math.round(hitNode.x + 40), y: Math.round(hitNode.y + 40) },
          { ...hitNode.data },
        );
        commitGraphUpdate(nextGraph, `Duplicate ${def?.label ?? hitNode.type}`);
        setSelectedNodeId(cloned.id);
        setSelectedNodeIds([cloned.id]);
      },
    });
    items.push({ kind: 'divider', id: 'div-del' });
    items.push({
      kind: 'item',
      id: 'del-node',
      label: 'Delete Logic Node',
      shortcut: ['Delete'],
      danger: true,
      onSelect: () => {
        commitGraphUpdate(removeNodeFromGraph(activeGraph, hitNode.id), 'Delete logic node');
        setSelectedNodeId(null);
        setSelectedNodeIds((prev) => prev.filter((id) => id !== hitNode.id));
      },
    });
    return items;
  }

  items.push({ kind: 'header', id: 'hdr-stage', label: activeGraph?.name ?? 'Node Logic Stage' });
  items.push({
    kind: 'item',
    id: 'add-trigger',
    label: 'Add Event Trigger (On Click)',
    onSelect: () => handleAddNodeFromPalette('event.on-click'),
  });
  items.push({
    kind: 'item',
    id: 'add-action',
    label: 'Add Action (Modify Layer)',
    onSelect: () => handleAddNodeFromPalette('action.set-layer'),
  });
  items.push({
    kind: 'item',
    id: 'add-branch',
    label: 'Add Condition (If / Else)',
    onSelect: () => handleAddNodeFromPalette('logic.branch'),
  });
  if (activeGraph) {
    items.push({ kind: 'divider', id: 'div-org' });
    items.push({
      kind: 'item',
      id: 'create-frame',
      label: 'Create Logic Frame',
      shortcut: ['Mod', 'G'],
      onSelect: handleCreateOrWrapFrame,
    });
    items.push({
      kind: 'item',
      id: 'auto-arrange',
      label: 'Auto-Arrange Graph',
      onSelect: handleAutoArrange,
    });
    items.push({ kind: 'divider', id: 'div-view' });
    items.push({ kind: 'item', id: 'fit-view', label: 'Fit Graph to View', onSelect: handleFitView });
    items.push({
      kind: 'item',
      id: 'reset-zoom',
      label: 'Reset Zoom (100%)',
      onSelect: handleResetZoom,
    });
  }
  return items;
}
