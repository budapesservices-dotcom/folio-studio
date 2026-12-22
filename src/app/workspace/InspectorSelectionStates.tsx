import type { JSX } from 'preact';
import type {
  ComponentDefinition,
  ComponentSlotDefinition,
  ComponentVariantAxis,
  DesignNode,
  FolioDocument,
} from '../../core/document/types';
import type { ShapeColorBlendMode } from '../../core/document/colorBlend';
import type { EditorTarget } from '../editorContext';
import type { StudioVectorActions } from './inspectorVectorHelpers';
import { InspectorComponentContractSection } from './InspectorComponentContractSection';
import { InspectorPageSettingsSection } from './InspectorPageSettingsSection';
import {
  InspectorAlignDistributeSection,
  InspectorTransformActions,
} from './InspectorVectorStudioSection';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import type { PageHeightUpdatePatch } from '../../engines/canvas/pageHeight';
import { findSharedFrameAncestor } from './selectionAlignment';

export interface InspectorMultiSelectionViewProps {
  activeEditorId: EditorTarget;
  selectedNodes: readonly DesignNode[];
  scopedNodes?: readonly DesignNode[];
  effectiveSelectedCount: number;
  colorBlendMode?: ShapeColorBlendMode;
  onChangeColorBlendMode?: (mode: ShapeColorBlendMode) => void;
  onDuplicateSelection: () => void;
  onCopySelection: () => void;
  onConvertToPath: (target: EditorTarget) => void;
  onSimplifyPath: (target: EditorTarget) => void;
  studioActions?: StudioVectorActions;
}

export function InspectorMultiSelectionView({
  activeEditorId,
  selectedNodes,
  scopedNodes = selectedNodes,
  effectiveSelectedCount,
  colorBlendMode = 'linear',
  onChangeColorBlendMode,
  onDuplicateSelection,
  onCopySelection,
  onConvertToPath,
  onSimplifyPath,
  studioActions,
}: InspectorMultiSelectionViewProps) {
  const hasConvertibleInMulti = selectedNodes.some(
    (node) => node.type === 'rect' || node.type === 'ellipse' || node.type === 'frame',
  );
  const hasPathsInMulti = selectedNodes.some((node) => node.type === 'path');
  const sharedFrame = findSharedFrameAncestor(selectedNodes, scopedNodes);
  const alignmentScopeLabel = sharedFrame ? 'FRAME' : 'SELECTION';
  const alignmentScopeTitle = sharedFrame
    ? 'Align and distribute selected objects against their shared Frame content bounds'
    : 'Align and distribute selected objects relative to each other';

  return (
    <div class="inspector-content multi-inspector inspector-zero-typing">
      <section class="inspector-quick-header">
        <div class="section-title-row">
          <span class="section-title">{effectiveSelectedCount} Layers Selected</span>
          <span class="inspector-type-tag">MULTI</span>
        </div>
        <div class="inspector-quick-actions-row">
          <button type="button" class="inspector-quick-icon-btn" onClick={onDuplicateSelection}>
            Duplicate
          </button>
          <button type="button" class="inspector-quick-icon-btn" onClick={onCopySelection}>
            Copy
          </button>
          {studioActions && (
            <>
              <button type="button" class="inspector-quick-icon-btn" onClick={studioActions.onDeselect}>
                Deselect
              </button>
              <button type="button" class="inspector-quick-icon-btn" onClick={studioActions.onInvertSelection}>
                Invert
              </button>
            </>
          )}
        </div>
        {studioActions?.onCombineSelection && (
          <button
            type="button"
            class="inspector-combine-btn"
            data-testid="inspector-combine-btn"
            onClick={studioActions.onCombineSelection}
            title="Render selected layers into 1 standalone SVG image"
          >
            Render to SVG ({effectiveSelectedCount})
          </button>
        )}
        {(hasConvertibleInMulti || hasPathsInMulti) && (
          <div class="inspector-quick-row cols-2">
            {hasConvertibleInMulti && (
              <button type="button" class="inspector-mini-btn" onClick={() => onConvertToPath(activeEditorId)}>
                Convert to Path
              </button>
            )}
            {hasPathsInMulti && (
              <button type="button" class="inspector-mini-btn" onClick={() => onSimplifyPath(activeEditorId)}>
                Simplify Paths
              </button>
            )}
          </div>
        )}
      </section>

      {studioActions && (
        <>
          <InspectorAlignDistributeSection
            selectedCount={effectiveSelectedCount}
            studioActions={studioActions}
            scopeLabel={alignmentScopeLabel}
            scopeTitle={alignmentScopeTitle}
          />
          <section class="property-section">
            <div class="section-title">Pathfinder &amp; Arrange</div>
            {onChangeColorBlendMode && (
              <div class="folio-prop-header-row" style={{ marginBottom: '6px' }}>
                <span class="folio-mini-label">Color Blend</span>
                <div class="folio-mini-seg" role="group" aria-label="Color blend mode for merge">
                  {([
                    { id: 'linear', label: 'Linear' },
                    { id: 'hard', label: 'Sharp' },
                    { id: 'single', label: 'Solid' },
                  ] as const).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      data-testid={`inspector-color-blend-${mode.id}`}
                      class={`folio-mini-seg-btn${colorBlendMode === mode.id ? ' is-active' : ''}`}
                      aria-pressed={colorBlendMode === mode.id}
                      onClick={() => onChangeColorBlendMode(mode.id)}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div class="inspector-quick-row cols-4">
              <button type="button" class="inspector-mini-btn" onClick={() => studioActions.onBooleanOp('unite')}>
                Unite
              </button>
              <button type="button" class="inspector-mini-btn" onClick={() => studioActions.onBooleanOp('subtract')}>
                Subtract
              </button>
              <button type="button" class="inspector-mini-btn" onClick={() => studioActions.onBooleanOp('intersect')}>
                Intersect
              </button>
              <button type="button" class="inspector-mini-btn" onClick={() => studioActions.onBooleanOp('exclude')}>
                Exclude
              </button>
            </div>
            <InspectorTransformActions
              studioActions={studioActions}
              selectedCount={effectiveSelectedCount}
              hasGroupSelected={selectedNodes.some((node) => node.type === 'group')}
            />
          </section>
        </>
      )}
    </div>
  );
}

export interface InspectorEmptyStateViewProps {
  activeEditorId: EditorTarget;
  editingMasterComponent: ComponentDefinition | null;
  renderIcon: (name: 'trash' | 'layers' | 'cursor') => JSX.Element;
  onUpdateMasterContract?: (
    component: ComponentDefinition,
    patch: {
      variants?: ComponentVariantAxis[];
      slots?: ComponentSlotDefinition[];
      nodeLogicEnabled?: boolean;
    },
  ) => void;
  onToggleComponentNodeLogic?: (component: ComponentDefinition, enabled?: boolean) => void;
  onQuickAdd: (type: 'rect' | 'text') => void;
  hasImageInsert: boolean;
  onTriggerImagePicker: () => void;
  runtimeNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  runtimeExplicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  focusedDocument?: FolioDocument;
  onUpdatePageHeight?: (patch: PageHeightUpdatePatch) => void;
  onCommitEdit?: () => void;
}

export function InspectorEmptyStateView({
  activeEditorId,
  editingMasterComponent,
  renderIcon,
  onUpdateMasterContract,
  onToggleComponentNodeLogic,
  onQuickAdd,
  hasImageInsert,
  onTriggerImagePicker,
  runtimeNodeOverrides,
  runtimeExplicitNodeOverrides,
  focusedDocument,
  onUpdatePageHeight,
  onCommitEdit,
}: InspectorEmptyStateViewProps) {
  if (activeEditorId === 'component' && editingMasterComponent) {
    return (
      <div class="inspector-content inspector-zero-typing">
        <div class="inspector-empty">
          <div class="empty-icon">{renderIcon('cursor')}</div>
          <strong>Master: {editingMasterComponent.name}</strong>
          <p>Select a layer inside Component Canvas to edit its properties.</p>
          {onToggleComponentNodeLogic && !onUpdateMasterContract && (
            <label class="toggle-row" style={{ width: '100%', marginBottom: '8px' }}>
              <span>Node Logic Enabled</span>
              <input
                type="checkbox"
                checked={Boolean(editingMasterComponent.nodeLogicEnabled)}
                onChange={(event) =>
                  onToggleComponentNodeLogic(editingMasterComponent, event.currentTarget.checked)
                }
              />
            </label>
          )}
          <div class="quick-add">
            <button type="button" onClick={() => onQuickAdd('rect')}>+ Rectangle</button>
            <button type="button" onClick={() => onQuickAdd('text')}>+ Text</button>
            {hasImageInsert && (
              <button type="button" onClick={onTriggerImagePicker}>+ Image</button>
            )}
          </div>
        </div>
        {onUpdateMasterContract && (
          <InspectorComponentContractSection
            instanceNode={null}
            instanceComponent={null}
            editingMasterComponent={editingMasterComponent}
            onUpdateInstanceVariant={() => {}}
            onUpdateInstanceSlot={() => {}}
            onUpdateMasterContract={onUpdateMasterContract}
            onToggleComponentNodeLogic={onToggleComponentNodeLogic}
            runtimeNodeOverrides={runtimeNodeOverrides}
            runtimeExplicitNodeOverrides={runtimeExplicitNodeOverrides}
          />
        )}
      </div>
    );
  }

  return (
    <div class="inspector-content inspector-zero-typing">
      <div class="inspector-empty">
        <div class="empty-icon">{renderIcon('cursor')}</div>
        <strong>Nothing selected</strong>
        <p>Select a layer on the canvas or in the Layers panel to edit its properties.</p>
        <div class="quick-add">
          <button type="button" onClick={() => onQuickAdd('rect')}>+ Rectangle</button>
          <button type="button" onClick={() => onQuickAdd('text')}>+ Text</button>
          {hasImageInsert && (
            <button type="button" onClick={onTriggerImagePicker}>+ Image</button>
          )}
        </div>
      </div>
      {activeEditorId === 'main' && focusedDocument && onUpdatePageHeight && (
        <InspectorPageSettingsSection
          document={focusedDocument}
          onUpdatePageHeight={onUpdatePageHeight}
          onCommitEdit={onCommitEdit}
        />
      )}
    </div>
  );
}

export function InspectorFallbackSelectionState({
  effectiveSelectedCount,
  multiSelectionProps,
  emptyStateProps,
}: {
  effectiveSelectedCount: number;
  multiSelectionProps: InspectorMultiSelectionViewProps;
  emptyStateProps: InspectorEmptyStateViewProps;
}) {
  return effectiveSelectedCount > 1
    ? <InspectorMultiSelectionView {...multiSelectionProps} effectiveSelectedCount={effectiveSelectedCount} />
    : <InspectorEmptyStateView {...emptyStateProps} />;
}
