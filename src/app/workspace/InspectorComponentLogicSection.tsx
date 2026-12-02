import type {
  ComponentDefinition,
  ComponentSlotDefinition,
  ComponentVariantAxis,
  DesignNode,
  DrawMaskMode,
  FolioProject,
} from '../../core/document/types';
import type { CanvasToolId } from '../../core/tools/operationContract';
import type { EditorTarget } from '../editorContext';
import type { StudioVectorActions } from './inspectorVectorHelpers';
import { InspectorComponentContractSection } from './InspectorComponentContractSection';
import { InspectorInteractionsSection } from './InspectorInteractionsSection';
import type {
  QuickInteractionConfig,
  QuickInteractionEntry,
  QuickInteractionScopeContext,
} from './quickInteractions';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import type { InspectorOverrideTargets } from './inspectorPanelTypes';
import { parseColorWithAlpha } from '../../core/document/styling';

export interface InspectorVectorMaskingControlProps {
  selectedNode: DesignNode;
  studioActions?: StudioVectorActions;
  onUpdateSelected: (patch: Partial<DesignNode>) => void;
  onCommitEdit: () => void;
}

export function InspectorVectorMaskingControl({
  selectedNode,
  studioActions,
  onUpdateSelected,
  onCommitEdit,
}: InspectorVectorMaskingControlProps) {
  const currentDrawMode: DrawMaskMode = selectedNode.drawMode ?? 'normal';
  const showPermanentSubtract =
    currentDrawMode === 'outside' || selectedNode.clipMaskMode === 'outside';

  return (
    <div class="inspector-acc-group" style={{ marginTop: '8px' }}>
      <label class="field-label">
        Vector Masking Mode
        <select
          class="select-field"
          aria-label="Draw mode"
          value={currentDrawMode}
          onChange={(event) => {
            const nextMode = event.currentTarget.value as DrawMaskMode;
            if (studioActions) {
              studioActions.onSetDrawMode(nextMode);
            } else {
              onUpdateSelected({ drawMode: nextMode });
              onCommitEdit();
            }
          }}
        >
          <option value="normal">Normal</option>
          <option value="inside">Draw Inside (Vector Clip)</option>
          <option value="outside">Draw Outside (Inverted Mask)</option>
        </select>
      </label>
      {showPermanentSubtract && studioActions && (
        <button
          type="button"
          class="inspector-mini-btn is-accent inspector-span-full"
          onClick={studioActions.onPermanentSubtractOutside}
        >
          Permanent Subtract (Pathfinder)
        </button>
      )}
    </div>
  );
}

export interface InspectorComponentLogicSectionProps {
  activeEditorId: EditorTarget;
  selectedNode: DesignNode;
  scopedNodes: readonly DesignNode[];
  selectedInstanceComponent: ComponentDefinition | null;
  editingMasterComponent: ComponentDefinition | null;
  instanceOverrideTargets?: InspectorOverrideTargets | null;
  project?: FolioProject;
  activePageId?: string;
  onUpdateInstanceOverride?: (
    childNodeId: string,
    patch: { fill?: string; stroke?: string; text?: string; visible?: boolean },
  ) => void;
  onUpdateInstanceVariant: (axisId: string, optionId: string) => void;
  onUpdateInstanceSlot: (slotId: string, patch: { text?: string; visible?: boolean }) => void;
  onUpdateMasterContract: (
    component: ComponentDefinition,
    patch: {
      variants?: ComponentVariantAxis[];
      slots?: ComponentSlotDefinition[];
      nodeLogicEnabled?: boolean;
    },
  ) => void;
  onToggleComponentNodeLogic?: (component: ComponentDefinition, enabled?: boolean) => void;
  onResetInstanceOverrides: () => void;
  onDetachInstance: () => void;
  onCommitEdit?: () => void;
  onConvertToPath: (target: EditorTarget) => void;
  onTogglePathClosed: (target: EditorTarget) => void;
  onSimplifyPath: (target: EditorTarget) => void;
  onChooseTool: (toolId: CanvasToolId, target: EditorTarget) => void;
  onCreateQuickInteraction?: (
    scopeContext: QuickInteractionScopeContext,
    config: QuickInteractionConfig,
  ) => { entryId: string } | null;
  onUpdateQuickInteraction?: (
    entry: QuickInteractionEntry,
    layerId: string,
    nextConfig: QuickInteractionConfig,
  ) => void;
  onDeleteQuickInteraction?: (entry: QuickInteractionEntry) => void;
  onOpenInteractionInNodeGraph?: (graphId: string, nodeIds: readonly string[]) => void;
  studioActions?: StudioVectorActions;
  runtimeNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  runtimeExplicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
}

export function InspectorComponentLogicSection({
  activeEditorId,
  selectedNode,
  scopedNodes,
  selectedInstanceComponent,
  editingMasterComponent,
  instanceOverrideTargets,
  project,
  activePageId,
  onUpdateInstanceOverride,
  onUpdateInstanceVariant,
  onUpdateInstanceSlot,
  onUpdateMasterContract,
  onToggleComponentNodeLogic,
  onResetInstanceOverrides,
  onDetachInstance,
  onCommitEdit,
  onConvertToPath,
  onTogglePathClosed,
  onSimplifyPath,
  onChooseTool,
  onCreateQuickInteraction,
  onUpdateQuickInteraction,
  onDeleteQuickInteraction,
  onOpenInteractionInNodeGraph,
  studioActions,
  runtimeNodeOverrides,
  runtimeExplicitNodeOverrides,
}: InspectorComponentLogicSectionProps) {
  const isConvertibleVector =
    selectedNode.type === 'rect' || selectedNode.type === 'ellipse' || selectedNode.type === 'frame';
  const isPathNode = selectedNode.type === 'path';
  const isComponentInstance = selectedNode.type === 'component-instance';

  const overrideTextNode = isComponentInstance ? instanceOverrideTargets?.textNode : undefined;
  const overrideFillNode = isComponentInstance ? instanceOverrideTargets?.fillNode : undefined;
  const hasDirectOverridesUi =
    isComponentInstance &&
    Boolean(onUpdateInstanceOverride) &&
    Boolean(overrideTextNode || overrideFillNode);

  const textOverrideVal =
    isComponentInstance && overrideTextNode
      ? selectedNode.overrides[overrideTextNode.id]?.text
      : undefined;
  const textVisibleOverrideVal =
    isComponentInstance && overrideTextNode
      ? selectedNode.overrides[overrideTextNode.id]?.visible
      : undefined;
  const fillOverrideVal =
    isComponentInstance && overrideFillNode
      ? selectedNode.overrides[overrideFillNode.id]?.fill
      : undefined;
  const strokeOverrideVal =
    isComponentInstance && overrideFillNode
      ? selectedNode.overrides[overrideFillNode.id]?.stroke
      : undefined;
  const fillVisibleOverrideVal =
    isComponentInstance && overrideFillNode
      ? selectedNode.overrides[overrideFillNode.id]?.visible
      : undefined;
  const fillNodeSupportsStroke =
    overrideFillNode !== undefined &&
    overrideFillNode !== null &&
    overrideFillNode.type !== 'text';

  return (
    <div class="inspector-acc-group">
      {/* Component Instance & Master Contract */}
      {(isComponentInstance || editingMasterComponent) && (
        <InspectorComponentContractSection
          instanceNode={isComponentInstance ? selectedNode : null}
          instanceComponent={selectedInstanceComponent}
          editingMasterComponent={editingMasterComponent}
          onUpdateInstanceVariant={onUpdateInstanceVariant}
          onUpdateInstanceSlot={onUpdateInstanceSlot}
          onUpdateMasterContract={onUpdateMasterContract}
          onToggleComponentNodeLogic={onToggleComponentNodeLogic}
          runtimeNodeOverrides={runtimeNodeOverrides}
          runtimeExplicitNodeOverrides={runtimeExplicitNodeOverrides}
        />
      )}

      {/* Direct Component Instance Overrides (Text & Fill) */}
      {hasDirectOverridesUi && isComponentInstance && onUpdateInstanceOverride && (
        <div class="folio-prop-group" data-testid="inspector-instance-overrides">
          <span class="folio-prop-label">Instance Overrides</span>
          {overrideTextNode && (
            <div class="folio-bp-field-block">
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {textOverrideVal !== undefined && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  {overrideTextNode.name} (Text)
                </span>
                {textOverrideVal !== undefined && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid="instance-override-reset-text"
                    title="Reset text override to master"
                    onClick={() => {
                      onUpdateInstanceOverride(overrideTextNode.id, { text: undefined });
                      onCommitEdit?.();
                    }}
                  >
                    ↺
                  </button>
                )}
              </div>
              <input
                type="text"
                class="folio-web-attr-input"
                data-testid="instance-override-text-input"
                aria-label={`Override ${overrideTextNode.name} text`}
                value={textOverrideVal ?? overrideTextNode.text}
                onInput={(event) =>
                  onUpdateInstanceOverride(overrideTextNode.id, {
                    text: event.currentTarget.value,
                  })
                }
                onBlur={() => onCommitEdit?.()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.currentTarget.blur();
                    onCommitEdit?.();
                  }
                }}
              />
            </div>
          )}
          {overrideFillNode && (
            <div class="folio-bp-field-block">
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {fillOverrideVal !== undefined && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  {overrideFillNode.name} (Fill)
                </span>
                {fillOverrideVal !== undefined && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid="instance-override-reset-fill"
                    title="Reset fill override to master"
                    onClick={() => {
                      onUpdateInstanceOverride(overrideFillNode.id, { fill: undefined });
                      onCommitEdit?.();
                    }}
                  >
                    ↺
                  </button>
                )}
              </div>
              <div class="folio-color-row">
                <input
                  type="color"
                  class="color-swatch"
                  data-testid="instance-override-fill-input"
                  aria-label={`Override ${overrideFillNode.name} fill`}
                  value={
                    parseColorWithAlpha(
                      fillOverrideVal ?? overrideFillNode.style.fill,
                      '#6366F1',
                    ).hex
                  }
                  onInput={(event) =>
                    onUpdateInstanceOverride(overrideFillNode.id, {
                      fill: event.currentTarget.value,
                    })
                  }
                  onPointerUp={() => onCommitEdit?.()}
                  onBlur={() => onCommitEdit?.()}
                />
                <span class="folio-field-hint">
                  {fillOverrideVal ?? overrideFillNode.style.fill}
                </span>
              </div>
            </div>
          )}
          {overrideFillNode && fillNodeSupportsStroke && (
            <div class="folio-bp-field-block">
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {strokeOverrideVal !== undefined && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  {overrideFillNode.name} (Stroke)
                </span>
                {strokeOverrideVal !== undefined && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid="instance-override-reset-stroke"
                    title="Reset stroke override to master"
                    onClick={() => {
                      onUpdateInstanceOverride(overrideFillNode.id, { stroke: undefined });
                      onCommitEdit?.();
                    }}
                  >
                    ↺
                  </button>
                )}
              </div>
              <div class="folio-color-row">
                <input
                  type="color"
                  class="color-swatch"
                  data-testid="instance-override-stroke-input"
                  aria-label={`Override ${overrideFillNode.name} stroke`}
                  value={
                    parseColorWithAlpha(
                      strokeOverrideVal ?? overrideFillNode.style.stroke,
                      '#4A5568',
                    ).hex
                  }
                  onInput={(event) =>
                    onUpdateInstanceOverride(overrideFillNode.id, {
                      stroke: event.currentTarget.value,
                    })
                  }
                  onPointerUp={() => onCommitEdit?.()}
                  onBlur={() => onCommitEdit?.()}
                />
                <span class="folio-field-hint">
                  {strokeOverrideVal ?? overrideFillNode.style.stroke}
                </span>
              </div>
            </div>
          )}
          {(overrideTextNode || overrideFillNode) && (
            <div class="folio-bp-field-block">
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {(textVisibleOverrideVal !== undefined ||
                    fillVisibleOverrideVal !== undefined) && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  Layer Visibility
                </span>
                {(textVisibleOverrideVal !== undefined ||
                  fillVisibleOverrideVal !== undefined) && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid="instance-override-reset-visible"
                    title="Reset visibility overrides to master"
                    onClick={() => {
                      if (overrideTextNode && textVisibleOverrideVal !== undefined) {
                        onUpdateInstanceOverride(overrideTextNode.id, { visible: undefined });
                      }
                      if (overrideFillNode && fillVisibleOverrideVal !== undefined) {
                        onUpdateInstanceOverride(overrideFillNode.id, { visible: undefined });
                      }
                      onCommitEdit?.();
                    }}
                  >
                    ↺
                  </button>
                )}
              </div>
              <div class="inspector-quick-row cols-2">
                {overrideTextNode && (
                  <button
                    type="button"
                    class="inspector-mini-btn"
                    data-testid="instance-override-toggle-text-visible"
                    onClick={() => {
                      const effectiveVis = textVisibleOverrideVal ?? overrideTextNode.visible;
                      onUpdateInstanceOverride(overrideTextNode.id, { visible: !effectiveVis });
                      onCommitEdit?.();
                    }}
                  >
                    {(textVisibleOverrideVal ?? overrideTextNode.visible) ? 'Hide Text' : 'Show Text'}
                  </button>
                )}
                {overrideFillNode && (
                  <button
                    type="button"
                    class="inspector-mini-btn"
                    data-testid="instance-override-toggle-fill-visible"
                    onClick={() => {
                      const effectiveVis = fillVisibleOverrideVal ?? overrideFillNode.visible;
                      onUpdateInstanceOverride(overrideFillNode.id, { visible: !effectiveVis });
                      onCommitEdit?.();
                    }}
                  >
                    {(fillVisibleOverrideVal ?? overrideFillNode.visible) ? 'Hide Surface' : 'Show Surface'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {isComponentInstance && (
        <div class="inspector-quick-row cols-2">
          <button
            type="button"
            class="inspector-mini-btn"
            data-testid="inspector-reset-instance-overrides-btn"
            onClick={onResetInstanceOverrides}
            disabled={Object.keys(selectedNode.overrides).length === 0}
          >
            Reset Overrides
          </button>
          <button
            type="button"
            class="inspector-mini-btn"
            data-testid="inspector-detach-instance-btn"
            onClick={onDetachInstance}
          >
            Detach Instance
          </button>
        </div>
      )}

      {/* Vector Path Operations */}
      {(isConvertibleVector || isPathNode) && (
        <div class="inspector-quick-row cols-2">
          {isConvertibleVector && (
            <button
              type="button"
              class="inspector-mini-btn"
              onClick={() => onConvertToPath(activeEditorId)}
            >
              Convert to Path
            </button>
          )}
          {isPathNode && (
            <>
              <button
                type="button"
                class="inspector-mini-btn"
                onClick={() => onChooseTool('direct-selection', activeEditorId)}
              >
                Edit Points (A)
              </button>
              <button
                type="button"
                class="inspector-mini-btn"
                onClick={() => onTogglePathClosed(activeEditorId)}
              >
                {selectedNode.closed ? 'Open Path' : 'Close Path'}
              </button>
              <button
                type="button"
                class="inspector-mini-btn"
                onClick={() => onSimplifyPath(activeEditorId)}
              >
                Simplify Path
              </button>
            </>
          )}
        </div>
      )}

      {/* Quick Interactions */}
      {project &&
        activePageId &&
        onCreateQuickInteraction &&
        onUpdateQuickInteraction &&
        onDeleteQuickInteraction &&
        onOpenInteractionInNodeGraph && (
          <InspectorInteractionsSection
            project={project}
            activeEditorId={activeEditorId}
            activePageId={activePageId}
            editingMasterComponent={editingMasterComponent}
            selectedNode={selectedNode}
            scopedNodes={scopedNodes}
            onCreateQuickInteraction={onCreateQuickInteraction}
            onUpdateQuickInteraction={onUpdateQuickInteraction}
            onDeleteQuickInteraction={onDeleteQuickInteraction}
            onOpenInteractionInNodeGraph={onOpenInteractionInNodeGraph}
          />
        )}

      {studioActions?.onOpenNodeLogic && (
        <button
          type="button"
          class="inspector-mini-btn is-accent inspector-span-full"
          onClick={studioActions.onOpenNodeLogic}
        >
          Open Node Logic
        </button>
      )}
    </div>
  );
}
