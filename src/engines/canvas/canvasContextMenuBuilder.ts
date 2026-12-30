import type { DesignNode } from '../../core/document/types';
import { isShapeContainerCapable, isShapeContainerNode } from '../../core/document/layers';
import type { StudioContextMenuEntry } from '../../shared/ui/StudioContextMenu';
import type { ToolWorkspaceScope } from './tools/types';
import type { CanvasContextMenuActions } from './canvasTypes';

export interface BuildCanvasContextMenuParams {
  hasObjectContext: boolean;
  selectedNodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  canvasNodes: readonly DesignNode[];
  workspace: ToolWorkspaceScope;
  zoom: number;
  documentBackground: string;
  contextMenuActions: CanvasContextMenuActions;
}

export interface CanvasContextMenuBuildResult {
  entries: StudioContextMenuEntry[];
  ariaLabel: string;
}

export function buildCanvasContextMenuEntries({
  hasObjectContext,
  selectedNodes,
  selectedNodeIds,
  canvasNodes,
  workspace,
  zoom,
  documentBackground,
  contextMenuActions,
}: BuildCanvasContextMenuParams): CanvasContextMenuBuildResult {
  const primarySelected = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const hasSelection = selectedNodeIds.length > 0;
  const showObjectMenu = hasObjectContext && hasSelection;
  const activeDrawMode = primarySelected?.drawMode ?? 'normal';
  const hasOutsideTargets = Boolean(
    primarySelected && (
      (primarySelected.clipMaskBaseId && primarySelected.clipMaskMode === 'outside') ||
      canvasNodes.some((n) => n.clipMaskBaseId === primarySelected.id && n.clipMaskMode === 'outside')
    ),
  );
  const canConvertToPath = selectedNodes.some(
    (n) => n.type === 'rect' || n.type === 'ellipse' || n.type === 'frame',
  );
  const hasGroupSelected = selectedNodes.some((n) => n.type === 'group');
  const isComponentInstance = primarySelected?.type === 'component-instance';

  const entries: StudioContextMenuEntry[] = [];

  if (showObjectMenu) {
    entries.push({
      kind: 'header',
      id: 'hdr-selection',
      label: primarySelected ? primarySelected.name : 'Selection',
      meta: `${selectedNodeIds.length} ${selectedNodeIds.length === 1 ? 'layer' : 'layers'}`,
    });
    if (contextMenuActions.onCut) {
      entries.push({ kind: 'item', id: 'cut', label: 'Cut', shortcut: ['Mod', 'X'], onSelect: contextMenuActions.onCut });
    }
    if (contextMenuActions.onCopy) {
      entries.push({ kind: 'item', id: 'copy', label: 'Copy', shortcut: ['Mod', 'C'], onSelect: contextMenuActions.onCopy });
    }
    if (contextMenuActions.onPaste) {
      entries.push({
        kind: 'item',
        id: 'paste',
        label: 'Paste',
        shortcut: ['Mod', 'V'],
        disabled: contextMenuActions.canPaste === false,
        onSelect: contextMenuActions.onPaste,
      });
    }
    if (contextMenuActions.onDuplicate) {
      entries.push({ kind: 'item', id: 'duplicate', label: 'Duplicate', shortcut: ['Mod', 'D'], onSelect: contextMenuActions.onDuplicate });
    }

    entries.push({ kind: 'divider', id: 'div-ops' });

    if (contextMenuActions.onCombineSelection && selectedNodeIds.length >= 2) {
      entries.push({
        kind: 'item',
        id: 'combine',
        label: 'Render to SVG',
        tone: 'accent',
        testId: 'canvas-context-combine-btn',
        onSelect: contextMenuActions.onCombineSelection,
      });
    }
    if (contextMenuActions.onGroupSelection && selectedNodeIds.length >= 2) {
      entries.push({ kind: 'item', id: 'group', label: 'Group Selection', shortcut: ['Mod', 'G'], onSelect: contextMenuActions.onGroupSelection });
    }
    if (contextMenuActions.onUngroupSelection && hasGroupSelected) {
      entries.push({ kind: 'item', id: 'ungroup', label: 'Ungroup', shortcut: ['Mod', 'Shift', 'G'], onSelect: contextMenuActions.onUngroupSelection });
    }
    if (isComponentInstance && primarySelected && contextMenuActions.onUnpackComponent) {
      entries.push({
        kind: 'item',
        id: 'unpack',
        label: 'Unpack Component to Layers',
        tone: 'accent',
        onSelect: () => contextMenuActions.onUnpackComponent!(primarySelected.id),
      });
    }
    if (primarySelected && isShapeContainerCapable(primarySelected) && contextMenuActions.onToggleShapeContainer) {
      const alreadyContainer = isShapeContainerNode(primarySelected);
      entries.push({
        kind: 'item',
        id: 'toggle-shape-container',
        label: alreadyContainer ? 'Release Container' : 'Set as Container',
        tone: alreadyContainer ? undefined : 'accent',
        testId: 'canvas-context-shape-container-btn',
        onSelect: () => contextMenuActions.onToggleShapeContainer!(primarySelected.id, !alreadyContainer),
      });
    }
    if (contextMenuActions.onSaveAsComponent) {
      entries.push({
        kind: 'item',
        id: 'save-comp',
        label: 'Save Selection as Component',
        onSelect: contextMenuActions.onSaveAsComponent,
      });
    }

    if (contextMenuActions.onArrange) {
      entries.push({ kind: 'divider', id: 'div-arrange' });
      entries.push({ kind: 'header', id: 'hdr-arrange', label: 'Arrange & Transform' });
      entries.push({ kind: 'item', id: 'arr-front', label: 'Bring to Front', shortcut: ['Mod', ']'], onSelect: () => contextMenuActions.onArrange!('front') });
      entries.push({ kind: 'item', id: 'arr-fwd', label: 'Bring Forward', shortcut: [']'], onSelect: () => contextMenuActions.onArrange!('forward') });
      entries.push({ kind: 'item', id: 'arr-bwd', label: 'Send Backward', shortcut: ['['], onSelect: () => contextMenuActions.onArrange!('backward') });
      entries.push({ kind: 'item', id: 'arr-back', label: 'Send to Back', shortcut: ['Mod', '['], onSelect: () => contextMenuActions.onArrange!('back') });
    }
    if (contextMenuActions.onFlip) {
      entries.push({ kind: 'item', id: 'flip-h', label: 'Flip Horizontal', onSelect: () => contextMenuActions.onFlip!('horizontal') });
      entries.push({ kind: 'item', id: 'flip-v', label: 'Flip Vertical', onSelect: () => contextMenuActions.onFlip!('vertical') });
    }
    if (canConvertToPath && contextMenuActions.onConvertToPath) {
      entries.push({ kind: 'item', id: 'to-path', label: 'Convert to Editable Path', onSelect: contextMenuActions.onConvertToPath });
    }

    entries.push({ kind: 'divider', id: 'div-select' });
    entries.push({ kind: 'header', id: 'hdr-select', label: 'Select & Draw Mode' });
    entries.push({ kind: 'item', id: 'sim-fill', label: 'Select Same Fill', onSelect: () => contextMenuActions.onSelectSimilar('fill') });
    entries.push({ kind: 'item', id: 'sim-stroke', label: 'Select Same Stroke', onSelect: () => contextMenuActions.onSelectSimilar('stroke') });
    entries.push({ kind: 'item', id: 'sim-type', label: 'Select Same Type', onSelect: () => contextMenuActions.onSelectSimilar('type') });
    entries.push({ kind: 'item', id: 'invert', label: 'Invert Selection', shortcut: ['Mod', 'Shift', 'I'], onSelect: contextMenuActions.onInvertSelection });
    entries.push({ kind: 'item', id: 'deselect', label: 'Deselect', shortcut: ['Esc'], onSelect: contextMenuActions.onDeselect });

    if (primarySelected) {
      entries.push({ kind: 'divider', id: 'div-drawmode' });
      for (const item of [
        { id: 'normal', label: 'Draw Normal' },
        { id: 'inside', label: 'Draw Inside' },
        { id: 'outside', label: 'Draw Outside' },
      ] as const) {
        entries.push({
          kind: 'item',
          id: `draw-${item.id}`,
          label: item.label,
          active: activeDrawMode === item.id,
          onSelect: () => contextMenuActions.onSetDrawMode(item.id),
        });
      }
      if (hasOutsideTargets) {
        entries.push({
          kind: 'item',
          id: 'perm-sub',
          label: 'Permanent Subtract (Pathfinder)',
          tone: 'accent',
          onSelect: contextMenuActions.onPermanentSubtractOutside,
        });
      }
    }

    entries.push({ kind: 'divider', id: 'div-state' });
    if (contextMenuActions.onToggleVisible) {
      entries.push({ kind: 'item', id: 'toggle-vis', label: primarySelected?.visible === false ? 'Show Layer' : 'Hide Layer', shortcut: ['Mod', 'Shift', 'H'], onSelect: contextMenuActions.onToggleVisible });
    }
    if (contextMenuActions.onToggleLock) {
      entries.push({ kind: 'item', id: 'toggle-lock', label: primarySelected?.locked ? 'Unlock Layer' : 'Lock Layer', shortcut: ['Mod', 'Shift', 'L'], onSelect: contextMenuActions.onToggleLock });
    }
    if (contextMenuActions.onRemoveFromCanvas) {
      entries.push({
        kind: 'item',
        id: 'remove-canvas',
        label: 'Remove from Canvas',
        onSelect: contextMenuActions.onRemoveFromCanvas,
      });
    }
    if (contextMenuActions.onDeleteSelection) {
      entries.push({
        kind: 'item',
        id: 'delete-selection',
        label: 'Delete',
        shortcut: ['Delete'],
        tone: 'danger',
        onSelect: contextMenuActions.onDeleteSelection,
      });
    }
  } else {
    // Empty canvas / pasteboard right-click menu
    entries.push({
      kind: 'header',
      id: 'hdr-canvas',
      label: workspace === 'component' ? 'Component Canvas' : 'Canvas',
      meta: `${Math.round(zoom * 100)}%`,
    });
    if (contextMenuActions.onPaste) {
      entries.push({
        kind: 'item',
        id: 'paste',
        label: 'Paste Here',
        shortcut: ['Mod', 'V'],
        disabled: contextMenuActions.canPaste === false,
        onSelect: contextMenuActions.onPaste,
      });
    }
    if (contextMenuActions.onSelectAll) {
      entries.push({
        kind: 'item',
        id: 'select-all',
        label: 'Select All Layers',
        shortcut: ['Mod', 'A'],
        disabled: canvasNodes.length === 0,
        onSelect: contextMenuActions.onSelectAll,
      });
    }
    if (hasSelection) {
      entries.push({
        kind: 'item',
        id: 'deselect',
        label: 'Deselect All',
        shortcut: ['Esc'],
        onSelect: contextMenuActions.onDeselect,
      });
    }

    if (contextMenuActions.onQuickAdd) {
      entries.push({ kind: 'divider', id: 'div-add' });
      entries.push({ kind: 'header', id: 'hdr-add', label: 'Quick Add' });
      entries.push({ kind: 'item', id: 'add-rect', label: 'Add Rectangle', shortcut: ['R'], onSelect: () => contextMenuActions.onQuickAdd!('rect') });
      entries.push({ kind: 'item', id: 'add-ellipse', label: 'Add Circle / Ellipse', shortcut: ['O'], onSelect: () => contextMenuActions.onQuickAdd!('ellipse') });
      entries.push({ kind: 'item', id: 'add-tri', label: 'Add Triangle', shortcut: ['Shift', 'T'], onSelect: () => contextMenuActions.onQuickAdd!('triangle') });
      entries.push({ kind: 'item', id: 'add-text', label: 'Add Text', shortcut: ['T'], onSelect: () => contextMenuActions.onQuickAdd!('text') });
      if (workspace === 'main') {
        entries.push({ kind: 'item', id: 'add-frame', label: 'Add Frame', shortcut: ['F'], onSelect: () => contextMenuActions.onQuickAdd!('frame') });
      }
    }

    if (contextMenuActions.onChangeBackground) {
      entries.push({ kind: 'divider', id: 'div-bg' });
      entries.push({ kind: 'header', id: 'hdr-bg', label: 'Canvas Background' });
      entries.push({
        kind: 'item',
        id: 'bg-trans',
        label: 'Transparent Checkerboard',
        active: documentBackground === '#00000000' || documentBackground === 'transparent',
        onSelect: () => contextMenuActions.onChangeBackground!('#00000000'),
      });
      entries.push({
        kind: 'item',
        id: 'bg-white',
        label: 'Clean White (#FFFFFF)',
        active: documentBackground.toUpperCase() === '#FFFFFF',
        onSelect: () => contextMenuActions.onChangeBackground!('#FFFFFF'),
      });
      entries.push({
        kind: 'item',
        id: 'bg-dark',
        label: 'Studio Dark (#111827)',
        active: documentBackground.toUpperCase() === '#111827',
        onSelect: () => contextMenuActions.onChangeBackground!('#111827'),
      });
    }

    if (contextMenuActions.onResetView) {
      entries.push({ kind: 'divider', id: 'div-view' });
      entries.push({
        kind: 'item',
        id: 'reset-zoom',
        label: 'Reset Zoom to 100%',
        shortcut: ['Mod', '0'],
        onSelect: contextMenuActions.onResetView,
      });
    }
  }

  return {
    entries,
    ariaLabel: showObjectMenu ? 'Canvas object actions' : 'Canvas actions',
  };
}
