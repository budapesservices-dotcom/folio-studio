/**
 * Shared interaction state types and UI constants for NodeLogicWorkspace.
 */

import type { LogicConnection } from '../../core/document/types';
import type { LogicNodeCategory } from '../../engines/prototype';
import type { LogicPoint, SnapLogicPortMatch } from './nodeLogicGraphHelpers';

export interface WirePatchState {
  readonly mode: 'drag' | 'click';
  readonly pointerId: number | null;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly hasDragged: boolean;
  readonly anchorNodeId: string;
  readonly anchorPortId: string;
  readonly anchorDirection: 'in' | 'out';
  readonly pointerWorld: LogicPoint;
  readonly snapTarget: SnapLogicPortMatch | null;
  readonly detachedConnection?: LogicConnection;
}

export interface WireLiftCandidate {
  readonly connection: LogicConnection;
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
}

export interface NodeDragState {
  readonly nodeIds: readonly string[];
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly dx: number;
  readonly dy: number;
}

export interface MarqueeDragState {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startWorld: LogicPoint;
  readonly currentWorld: LogicPoint;
  readonly hasDragged: boolean;
  readonly additive: boolean;
  readonly baseSelection: readonly string[];
}

export interface FrameDragState {
  readonly frameId: string;
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly dx: number;
  readonly dy: number;
}

export interface PanDragState {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly originPanX: number;
  readonly originPanY: number;
}

export interface StageContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly nodeId: string | null;
}

export const DRAG_ACTIVATION_THRESHOLD_PX = 5;
export const WIRE_SNAP_RADIUS_WORLD = 28;

export const CATEGORY_FILTER_OPTIONS: readonly { id: 'all' | LogicNodeCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'source', label: 'Sources' },
  { id: 'event', label: 'Events' },
  { id: 'state', label: 'State' },
  { id: 'logic', label: 'Logic' },
  { id: 'action', label: 'Actions' },
  { id: 'flow', label: 'Flow' },
  { id: 'network', label: 'Network' },
];

export const CATEGORY_MARKERS: Record<LogicNodeCategory | 'custom', { glyph: string; label: string }> = {
  source: { glyph: '◈', label: 'Source' },
  event: { glyph: '◆', label: 'Event' },
  state: { glyph: '■', label: 'State' },
  logic: { glyph: '⬡', label: 'Logic' },
  action: { glyph: '▸', label: 'Action' },
  flow: { glyph: '◷', label: 'Flow' },
  network: { glyph: '⇄', label: 'Network' },
  custom: { glyph: '○', label: 'Custom' },
};
