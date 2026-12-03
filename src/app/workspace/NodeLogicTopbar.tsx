/**
 * Top graph control bar and Live Preview bridge bar for NodeLogicWorkspace.
 */

import type { RefObject } from 'preact';
import type { FolioPage, LogicGraph } from '../../core/document/types';
import type { NodeLogicOwnerContext } from './nodeLogicGraphHelpers';
import { StudioIcon } from './StudioIcon';

export interface NodeLogicTopbarProps {
  readonly topbarRef: RefObject<HTMLDivElement>;
  readonly presetsButtonRef: RefObject<HTMLButtonElement>;
  readonly browserOpen: boolean;
  readonly totalGraphsCount: number;
  readonly effectiveOwnerContext: NodeLogicOwnerContext;
  readonly ownerBreadcrumb: {
    readonly scopeLabel: string;
    readonly ownerName: string;
    readonly fullLabel: string;
  };
  readonly activePage: FolioPage;
  readonly scopedGraphs: readonly LogicGraph[];
  readonly activeGraph: LogicGraph | null;
  readonly renamingGraph: boolean;
  readonly graphNameDraft: string;
  readonly selectedNodeId: string | null;
  readonly selectedNodeIds: readonly string[];
  readonly presetsOpen: boolean;
  readonly savedFramePresetsCount: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly zoom: number;
  readonly onToggleBrowser: () => void;
  readonly onOpenOwner?: (owner: NodeLogicOwnerContext) => void;
  readonly onChangeOwnerScope: (nextScope: string) => void;
  readonly onGraphNameDraftInput: (value: string) => void;
  readonly onCommitGraphRename: () => void;
  readonly onCancelGraphRename: () => void;
  readonly onStartGraphRename: () => void;
  readonly onSelectGraph: (graphId: string) => void;
  readonly onCreateEmptyGraph: () => void;
  readonly onCreateOrWrapFrame: () => void;
  readonly onTogglePresets: () => void;
  readonly onDeleteActiveGraph: () => void;
  readonly onStepZoom: (direction: 'in' | 'out') => void;
  readonly onFitView: () => void;
  readonly onOpenLivePreview: () => void;
}

export function NodeLogicTopbar({
  topbarRef,
  presetsButtonRef,
  browserOpen,
  totalGraphsCount,
  effectiveOwnerContext,
  ownerBreadcrumb,
  activePage,
  scopedGraphs,
  activeGraph,
  renamingGraph,
  graphNameDraft,
  selectedNodeId,
  selectedNodeIds,
  presetsOpen,
  savedFramePresetsCount,
  errorCount,
  warningCount,
  zoom,
  onToggleBrowser,
  onOpenOwner,
  onChangeOwnerScope,
  onGraphNameDraftInput,
  onCommitGraphRename,
  onCancelGraphRename,
  onStartGraphRename,
  onSelectGraph,
  onCreateEmptyGraph,
  onCreateOrWrapFrame,
  onTogglePresets,
  onDeleteActiveGraph,
  onStepZoom,
  onFitView,
  onOpenLivePreview,
}: NodeLogicTopbarProps) {
  return (
    <div ref={topbarRef} class="nl-topbar">
      <div class="nl-topbar-left">
        <button
          type="button"
          class={`nl-bar-btn ${browserOpen ? 'is-active' : ''}`}
          data-testid="nl-browser-toggle"
          aria-expanded={browserOpen}
          title="Browse all Project, Page, and Component logic graphs"
          onClick={onToggleBrowser}
        >
          <StudioIcon name="layers" />
          <span>Graphs ({totalGraphsCount})</span>
        </button>

        <div
          class="nl-owner-breadcrumb"
          data-testid="nl-owner-breadcrumb"
          data-owner-scope={effectiveOwnerContext.scope}
          title={ownerBreadcrumb.fullLabel}
        >
          <span class="nl-owner-scope-tag">{ownerBreadcrumb.scopeLabel}</span>
          <span class="nl-owner-sep" aria-hidden="true">&gt;</span>
          <strong class="nl-owner-name">{ownerBreadcrumb.ownerName}</strong>
          <span class="nl-owner-sep" aria-hidden="true">&gt;</span>
          <span class="nl-owner-leaf">Node Logic</span>
        </div>

        {onOpenOwner && (
          <button
            type="button"
            class="nl-bar-btn"
            data-testid="nl-open-active-owner-btn"
            title={`Open ${ownerBreadcrumb.scopeLabel} “${ownerBreadcrumb.ownerName}” in Canvas`}
            onClick={() => onOpenOwner(effectiveOwnerContext)}
          >
            Open Owner
          </button>
        )}

        {effectiveOwnerContext.scope !== 'component' && (
          <select
            class="select-field nl-scope-select"
            aria-label="Node Logic owner scope"
            data-testid="nl-owner-scope-select"
            value={effectiveOwnerContext.scope}
            onChange={(event) => onChangeOwnerScope(event.currentTarget.value)}
          >
            <option value="page">Page: {activePage.name}</option>
            <option value="project">Project Scope</option>
          </select>
        )}

        {renamingGraph && activeGraph ? (
          <input
            class="nl-graph-rename-input"
            aria-label="Logic graph name"
            autoFocus
            value={graphNameDraft}
            onInput={(event) => onGraphNameDraftInput(event.currentTarget.value)}
            onBlur={onCommitGraphRename}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onCommitGraphRename();
              if (event.key === 'Escape') onCancelGraphRename();
            }}
          />
        ) : (
          <select
            class="select-field nl-graph-select"
            aria-label="Active logic graph"
            value={activeGraph?.id ?? ''}
            disabled={scopedGraphs.length === 0}
            onChange={(event) => onSelectGraph(event.currentTarget.value)}
          >
            {scopedGraphs.length === 0 ? (
              <option value="">No logic graphs for {ownerBreadcrumb.ownerName}</option>
            ) : (
              scopedGraphs.map((graph) => (
                <option key={graph.id} value={graph.id}>
                  {graph.name} ({graph.nodes.length} nodes)
                </option>
              ))
            )}
          </select>
        )}

        {activeGraph && !renamingGraph && (
          <button
            type="button"
            class="nl-bar-icon-btn"
            title="Rename logic graph"
            aria-label="Rename logic graph"
            onClick={onStartGraphRename}
          >
            <StudioIcon name="edit" />
          </button>
        )}

        <button
          type="button"
          class="nl-bar-btn"
          onClick={onCreateEmptyGraph}
        >
          + Graph
        </button>

        {activeGraph && (
          <button
            type="button"
            class={`nl-bar-btn ${selectedNodeIds.length > 0 ? 'is-accent' : ''}`}
            data-testid="nl-create-frame-btn"
            title="Wrap selected nodes into a Smart Logic Frame, or create an empty Frame (Ctrl+G / Shift+G)"
            onClick={onCreateOrWrapFrame}
          >
            {selectedNodeIds.length > 1
              ? `Wrap Frame (${selectedNodeIds.length})`
              : selectedNodeIds.length === 1 || selectedNodeId
                ? 'Wrap Frame'
                : '+ Frame'}
          </button>
        )}

        <div class="nl-presets-anchor">
          <button
            ref={presetsButtonRef}
            type="button"
            class={`nl-bar-btn ${presetsOpen ? 'is-active' : ''}`}
            data-testid="nl-presets-btn"
            aria-haspopup="menu"
            aria-expanded={presetsOpen}
            onClick={onTogglePresets}
          >
            Presets{savedFramePresetsCount > 0 ? ` (${savedFramePresetsCount})` : ''}
          </button>
        </div>

        {activeGraph && (
          <button
            type="button"
            class="nl-bar-icon-btn nl-bar-icon-danger"
            title="Delete active logic graph"
            aria-label="Delete active logic graph"
            onClick={onDeleteActiveGraph}
          >
            <StudioIcon name="trash" />
          </button>
        )}
      </div>

      <div class="nl-topbar-right">
        <div class="nl-diag-summary nl-tabular" aria-live="polite">
          {errorCount > 0 ? (
            <span class="nl-diag-text is-error">{errorCount} error{errorCount === 1 ? '' : 's'}</span>
          ) : warningCount > 0 ? (
            <span class="nl-diag-text is-warning">{warningCount} warning{warningCount === 1 ? '' : 's'}</span>
          ) : activeGraph ? (
            <span class="nl-diag-text is-ok">Valid · {activeGraph.nodes.length} nodes · {activeGraph.connections.length} wires</span>
          ) : (
            <span class="nl-diag-text">Ready</span>
          )}
        </div>

        <div class="nl-zoom-controls" role="group" aria-label="Node graph zoom">
          <button type="button" class="nl-bar-icon-btn" title="Zoom out" aria-label="Zoom out graph" onClick={() => onStepZoom('out')}>
            <StudioIcon name="minus" />
          </button>
          <span class="nl-zoom-label nl-tabular">{Math.round(zoom * 100)}%</span>
          <button type="button" class="nl-bar-icon-btn" title="Zoom in" aria-label="Zoom in graph" onClick={() => onStepZoom('in')}>
            <StudioIcon name="plus" />
          </button>
          <button type="button" class="nl-bar-btn" title="Fit graph to viewport" onClick={onFitView}>
            Fit
          </button>
        </div>

        <button
          type="button"
          class="nl-preview-cta"
          onClick={onOpenLivePreview}
        >
          <StudioIcon name="preview" />
          <span>Test in Live Preview</span>
        </button>
      </div>
    </div>
  );
}
