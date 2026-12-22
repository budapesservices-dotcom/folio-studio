import { useEffect, useRef, useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { isShapeContainerNode } from '../core/document/layers';
import type { DesignNode, InteractiveStateId } from '../core/document/types';
import { PANEL_RESIZE_CONSTRAINTS } from './panelResize';
import { InspectorAccordionSection, InspectorAccordionToolbar } from './workspace/InspectorAccordion';
import { InspectorInteractiveStateSection, InspectorQuickHeaderActions } from './workspace/InspectorInteractiveStateSection';
import { InspectorObjectRoleSection } from './workspace/InspectorObjectRoleSection';
import { InspectorFrameLayoutSection } from './workspace/InspectorFrameLayoutSection';
import { InspectorAlignDistributeSection, resolveInspectorAlignmentScope } from './workspace/InspectorVectorStudioSection';
import { InspectorSizePositionSection } from './workspace/InspectorSizePositionSection';
import { InspectorAppearanceSection } from './workspace/InspectorAppearanceSection';
import { INSPECTOR_FONT_FAMILIES, InspectorTypographySection } from './workspace/InspectorTypographySection';
import { InspectorModernEffectsSection } from './workspace/InspectorModernEffectsSection';
import { Surface3DSection } from './inspector/effects3d';
import { InspectorResponsiveSemanticSection } from './workspace/InspectorResponsiveSemanticSection';
import {
  InspectorAdvancedSection,
  countActiveAdvancedSettings,
} from './workspace/InspectorAdvancedSection';
import {
  InspectorComponentLogicSection,
  InspectorVectorMaskingControl,
} from './workspace/InspectorComponentLogicSection';
import {
  InspectorEmptyStateView,
  InspectorMultiSelectionView,
} from './workspace/InspectorSelectionStates';
import { StudioContextMenu } from './workspace/StudioContextMenu';
import { resolveInspectorContext } from './workspace/inspectorContext';
import { countTotalResponsiveOverrides } from './workspace/inspectorResponsiveHelpers';
import {
  buildInspectorContextEntries,
  getDefaultInspectorOpenSections,
  resolveInspectorLayoutBadge,
  type InspectorAccordionSectionId,
  type InspectorOverrideTargets,
  type InspectorPanelProps,
} from './workspace/inspectorPanelTypes';
const BoneInspectorSection = lazy(() =>
  import('./workspace/BoneInspectorSection').then((module) => ({ default: module.BoneInspectorSection })),
);
const InstanceRigPreviewSection = lazy(() =>
  import('./workspace/BoneInspectorSection').then((module) => ({ default: module.InstanceRigPreviewSection })),
);

export {
  INSPECTOR_FONT_FAMILIES,
  getDefaultInspectorOpenSections,
  type InspectorAccordionSectionId,
  type InspectorOverrideTargets,
  type InspectorPanelProps,
};

interface InspectorSelectedNodeBodyProps {
  panel: InspectorPanelProps;
  selectedNode: DesignNode;
}

function InspectorSelectedNodeBody({ panel, selectedNode }: InspectorSelectedNodeBodyProps) {
  const {
    activeEditorId,
    scopedNodes = [],
    canRemoveFromCanvas,
    selectedInstanceComponent,
    editingMasterComponent = null,
    instanceOverrideTargets,
    activeBreakpoint,
    designTokens,
    defaultFillColor,
    project,
    activePageId,
    onCommitEdit,
    onRemoveFromCanvas,
    onUpdateSelected,
    onUpdateSelectedStyle,
    onTogglePropertyKeyframe,
    isPropertyKeyedAtPlayhead,
    positionLockedByMotionPath = false,
    autoOrientByMotionPath = false,
    onApplyAutoLayout,
    onConvertFrameLayoutMode,
    onSwitchBreakpoint,
    onUpdateInstanceOverride,
    onUpdateInstanceVariant,
    onUpdateInstanceSlot,
    onUpdateMasterContract,
    onToggleComponentNodeLogic,
    onResetInstanceOverrides,
    onDetachInstance,
    onConvertToPath,
    onTogglePathClosed,
    onSimplifyPath,
    onChooseTool,
    onDuplicateSelection,
    onCopySelection,
    onCreateQuickInteraction,
    onUpdateQuickInteraction,
    onDeleteQuickInteraction,
    onOpenInteractionInNodeGraph,
    onImportFontFiles,
    onReplaceImageFile,
    onSelectNode,
    onPromoteSelectionToComponent,
    studioActions,
    runtimeNodeOverrides,
    runtimeExplicitNodeOverrides,
  } = panel;

  const parentNode = selectedNode.parentId
    ? scopedNodes.find((node) => node.id === selectedNode.parentId) ?? null
    : null;
  const parentLayoutMode = parentNode?.layout?.mode;
  const isShapeContainer = isShapeContainerNode(selectedNode);
  const { scopeLabel: alignmentScopeLabel, scopeTitle: alignmentScopeTitle } = resolveInspectorAlignmentScope(selectedNode, scopedNodes);

  const [openSections, setOpenSections] = useState<Record<InspectorAccordionSectionId, boolean>>(
    () => getDefaultInspectorOpenSections(selectedNode.type, { parentLayoutMode, isShapeContainer }),
  );
  const [activeState, setActiveState] = useState<InteractiveStateId>('default');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const sectionResetKey = `${selectedNode.type}|${parentLayoutMode ?? ''}|${isShapeContainer ? '1' : '0'}`;
  const prevSectionResetKeyRef = useRef(sectionResetKey);

  useEffect(() => { setActiveState('default'); }, [selectedNode.id]);
  useEffect(() => {
    if (prevSectionResetKeyRef.current === sectionResetKey) return;
    prevSectionResetKeyRef.current = sectionResetKey;
    setOpenSections(getDefaultInspectorOpenSections(selectedNode.type, { parentLayoutMode, isShapeContainer }));
  }, [sectionResetKey, selectedNode.type, parentLayoutMode, isShapeContainer]);

  const hasQuickInteractions = Boolean(
    project &&
      activePageId &&
      onCreateQuickInteraction &&
      onUpdateQuickInteraction &&
      onDeleteQuickInteraction &&
      onOpenInteractionInNodeGraph,
  );

  const ctx = resolveInspectorContext({
    selectedNode,
    parentNode,
    editingMasterComponent,
    hasQuickInteractions,
    hasOpenNodeLogic: Boolean(studioActions?.onOpenNodeLogic),
  });

  const directChildCount =
    ctx.isShapeContainer || selectedNode.type === 'group'
      ? scopedNodes.filter((n) => n.parentId === selectedNode.id).length
      : 0;

  const visibleSectionIds = ctx.visibleSectionIds;
  const openCount = visibleSectionIds.filter((id) => openSections[id]).length;
  const allExpanded = openCount === visibleSectionIds.length;

  const toggleSection = (id: string) => {
    const typedId = id as InspectorAccordionSectionId;
    setOpenSections((prev) => ({ ...prev, [typedId]: !prev[typedId] }));
  };

  const setAllSectionsOpen = (nextOpen: boolean) => {
    setOpenSections((prev) => {
      const next = { ...prev };
      for (const id of visibleSectionIds) {
        next[id] = nextOpen;
      }
      return next;
    });
  };

  const handleUpdateExtendedStyle = (patch: Record<string, unknown>) => {
    const isPrimitiveOnly = Object.values(patch).every(
      (value) => typeof value === 'string' || typeof value === 'number',
    );
    if (isPrimitiveOnly) {
      onUpdateSelectedStyle(patch as Record<string, string | number>);
      return;
    }
    if (
      selectedNode.type === 'rect' ||
      selectedNode.type === 'frame' ||
      selectedNode.type === 'ellipse' ||
      selectedNode.type === 'path' ||
      selectedNode.type === 'text' ||
      selectedNode.type === 'image'
    ) {
      onUpdateSelected({
        style: {
          ...selectedNode.style,
          ...patch,
        },
      } as Partial<DesignNode>);
    }
  };

  const isPseudoState = activeState !== 'default';
  const layoutBadge = resolveInspectorLayoutBadge(selectedNode, parentNode);
  const totalResponsiveOverrides = countTotalResponsiveOverrides(selectedNode.responsive);
  const activeAdvancedCount = countActiveAdvancedSettings(selectedNode);

  const inspectorContextEntries = contextMenu
    ? buildInspectorContextEntries({
        selectedNode,
        canRemoveFromCanvas,
        allExpanded,
        openCount,
        onDuplicateSelection,
        onCopySelection,
        onUpdateSelected,
        onCommitEdit,
        onSetAllSectionsOpen: setAllSectionsOpen,
        onRemoveFromCanvas,
        onPromoteSelectionToComponent,
      })
    : [];

  const resolveSectionBadge = (id: InspectorAccordionSectionId): string | undefined => {
    switch (id) {
      case 'size-position':
        return `${Math.round(selectedNode.width)}×${Math.round(selectedNode.height)}`;
      case 'appearance':
        if (isPseudoState) return `:${activeState}`;
        if (selectedNode.type === 'image') {
          return selectedNode.alt !== undefined ? 'ALT' : selectedNode.style.fit.toUpperCase();
        }
        return undefined;
      case 'text':
        return selectedNode.type === 'text'
          ? `${selectedNode.style.fontSize}${selectedNode.style.fontSizeUnit ?? 'px'}`
          : undefined;
      case 'layout-frame':
        return layoutBadge;
      case 'modern-effects':
        return (selectedNode.effects?.length ?? 0) > 0 ||
          Boolean(selectedNode.cssFilters) ||
          Boolean(selectedNode.blendMode && selectedNode.blendMode !== 'normal') ||
          Boolean(selectedNode.surface3d?.enabled)
          ? 'ACTIVE'
          : undefined;
      case 'responsive-semantic':
        return totalResponsiveOverrides > 0
          ? `${totalResponsiveOverrides} OVR`
          : activeBreakpoint.toUpperCase();
      case 'advanced':
        if (selectedNode.semanticTag) return `<${selectedNode.semanticTag}>`;
        return activeAdvancedCount > 0 ? `${activeAdvancedCount} SET` : undefined;
      case 'component-logic':
        return (
          selectedInstanceComponent?.name ??
          editingMasterComponent?.name ??
          (selectedNode.type === 'path' ? 'PATH' : 'LOGIC')
        );
    }
  };

  const renderSectionBody = (id: InspectorAccordionSectionId) => {
    switch (id) {
      case 'size-position':
        return (
          <InspectorSizePositionSection
            selectedNode={selectedNode}
            parentNode={parentNode}
            studioActions={studioActions}
            positionLockedByMotionPath={positionLockedByMotionPath}
            autoOrientByMotionPath={autoOrientByMotionPath}
            onUpdateSelected={onUpdateSelected}
            onApplyAutoLayout={onApplyAutoLayout}
            onCommitEdit={onCommitEdit}
          />
        );
      case 'appearance':
        return (
          <InspectorAppearanceSection
            selectedNode={selectedNode}
            activeState={activeState}
            designTokens={designTokens}
            assets={panel.assets ?? project?.assets}
            defaultFillColor={defaultFillColor}
            onUpdateSelected={onUpdateSelected}
            onUpdateSelectedStyle={handleUpdateExtendedStyle}
            onReplaceImageFile={onReplaceImageFile}
            onUploadMediaAsset={panel.onUploadMediaAsset}
            onConvertToPath={() => onConvertToPath(activeEditorId)}
            onCommitEdit={onCommitEdit}
          />
        );
      case 'text':
        if (selectedNode.type !== 'text') return null;
        return (
          <InspectorTypographySection
            selectedNode={selectedNode}
            activeState={activeState}
            defaultFillColor={defaultFillColor}
            projectAssets={project?.assets}
            onImportFontFiles={onImportFontFiles}
            onUpdateSelected={onUpdateSelected}
            onUpdateSelectedStyle={onUpdateSelectedStyle}
            onUpdateExtendedStyle={handleUpdateExtendedStyle}
            onCommitEdit={onCommitEdit}
          />
        );
      case 'layout-frame':
        return (
          <InspectorFrameLayoutSection
            selectedNode={selectedNode} parentNode={parentNode}
            autoLayoutConstructionPlan={panel.autoLayoutConstructionPlan} allowNestedAutoConstruct={panel.allowNestedAutoConstruct}
            onPreviewAutoLayoutConstruct={panel.onPreviewAutoLayoutConstruct} onCommitAutoLayoutConstruct={panel.onCommitAutoLayoutConstruct} onCancelAutoLayoutConstruct={panel.onCancelAutoLayoutConstruct}
            onUpdateSelected={onUpdateSelected} onApplyAutoLayout={onApplyAutoLayout} onConvertFrameLayoutMode={onConvertFrameLayoutMode} onCommitEdit={onCommitEdit}
          />
        );
      case 'modern-effects':
        return (
          <>
            <InspectorModernEffectsSection
              selectedNode={selectedNode}
              activeState={activeState}
              onUpdateSelected={onUpdateSelected}
              onCommitEdit={onCommitEdit}
              onTogglePropertyKeyframe={onTogglePropertyKeyframe}
              isPropertyKeyedAtPlayhead={isPropertyKeyedAtPlayhead}
            />
            <Surface3DSection
              selectedNode={selectedNode}
              onUpdateSelected={onUpdateSelected}
              onCommitEdit={onCommitEdit}
            />
            {ctx.showVectorMasking && (
              <InspectorVectorMaskingControl
                selectedNode={selectedNode}
                studioActions={studioActions}
                onUpdateSelected={onUpdateSelected}
                onCommitEdit={onCommitEdit}
              />
            )}
          </>
        );
      case 'responsive-semantic':
        return (
          <InspectorResponsiveSemanticSection
            selectedNode={selectedNode}
            parentNode={parentNode}
            activeBreakpoint={activeBreakpoint}
            project={project}
            activePageId={activePageId}
            onSwitchBreakpoint={onSwitchBreakpoint}
            onUpdateSelected={onUpdateSelected}
            onApplyAutoLayout={onApplyAutoLayout}
            onCommitEdit={onCommitEdit}
          />
        );
      case 'advanced':
        return (
          <InspectorAdvancedSection
            selectedNode={selectedNode}
            parentNode={parentNode}
            designTokens={designTokens}
            project={project}
            activePageId={activePageId}
            onUpdateSelected={onUpdateSelected}
            onApplyAutoLayout={onApplyAutoLayout}
            onSelectNode={onSelectNode}
            onFocusImageAlt={() => {
              setOpenSections((prev) => ({ ...prev, appearance: true }));
              if (typeof document !== 'undefined') {
                setTimeout(() => {
                  const altInput = document.querySelector<HTMLInputElement>(
                    '[data-testid="inspector-image-alt-input"]',
                  );
                  altInput?.focus();
                  altInput?.select();
                }, 0);
              }
            }}
            onCommitEdit={onCommitEdit}
          />
        );
      case 'component-logic':
        return (
          <InspectorComponentLogicSection
            activeEditorId={activeEditorId}
            selectedNode={selectedNode}
            scopedNodes={scopedNodes}
            selectedInstanceComponent={selectedInstanceComponent}
            editingMasterComponent={editingMasterComponent}
            instanceOverrideTargets={instanceOverrideTargets}
            project={project}
            activePageId={activePageId}
            onUpdateInstanceOverride={onUpdateInstanceOverride}
            onUpdateInstanceVariant={onUpdateInstanceVariant}
            onUpdateInstanceSlot={onUpdateInstanceSlot}
            onUpdateMasterContract={onUpdateMasterContract}
            onToggleComponentNodeLogic={onToggleComponentNodeLogic}
            onResetInstanceOverrides={onResetInstanceOverrides}
            onDetachInstance={onDetachInstance}
            onCommitEdit={onCommitEdit}
            onConvertToPath={onConvertToPath}
            onTogglePathClosed={onTogglePathClosed}
            onSimplifyPath={onSimplifyPath}
            onChooseTool={onChooseTool}
            onCreateQuickInteraction={onCreateQuickInteraction}
            onUpdateQuickInteraction={onUpdateQuickInteraction}
            onDeleteQuickInteraction={onDeleteQuickInteraction}
            onOpenInteractionInNodeGraph={onOpenInteractionInNodeGraph}
            studioActions={studioActions}
            runtimeNodeOverrides={runtimeNodeOverrides}
            runtimeExplicitNodeOverrides={runtimeExplicitNodeOverrides}
          />
        );
    }
  };

  return (
    <div
      class={`inspector-content inspector-zero-typing${isPseudoState ? ' is-state-editing' : ''}`}
      data-inspector-category={ctx.category}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.matches('input, select')) return;
        event.preventDefault();
        event.stopPropagation();
        setContextMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <InspectorAccordionToolbar
        allExpanded={allExpanded}
        openCount={openCount}
        totalCount={visibleSectionIds.length}
        onToggleAll={() => setAllSectionsOpen(!allExpanded)}
      />

      {/* HEADER IDENTITY & COMPACT QUICK ACTIONS */}
      <section class="inspector-quick-header" aria-label="Identity and interactive states">
        <div class="inspector-quick-name-row">
          <input
            type="text"
            class="text-field inspector-name-input"
            aria-label="Layer or Component Name"
            value={selectedNode.name}
            onInput={(event) => onUpdateSelected({ name: event.currentTarget.value })}
          />
          <span class="inspector-type-tag" data-testid="inspector-object-type-tag">
            {ctx.typeTag}
          </span>
        </div>

        <InspectorQuickHeaderActions
          selectedNode={selectedNode}
          studioActions={studioActions}
          onUpdateSelected={onUpdateSelected}
          onDuplicateSelection={onDuplicateSelection}
          onCommitEdit={onCommitEdit}
        />

        <InspectorObjectRoleSection
          selectedNode={selectedNode}
          directChildCount={directChildCount}
          onUpdateSelected={onUpdateSelected}
          onCommitEdit={onCommitEdit}
          onUngroupSelection={studioActions?.onUngroupSelection}
          onPromoteSelectionToComponent={onPromoteSelectionToComponent}
        />

        <InspectorInteractiveStateSection
          selectedNode={selectedNode}
          activeState={activeState}
          onSelectState={setActiveState}
          onUpdateSelected={onUpdateSelected}
          onCommitEdit={onCommitEdit}
        />
      </section>

      {studioActions && <InspectorAlignDistributeSection selectedCount={1} studioActions={studioActions} scopeLabel={alignmentScopeLabel} scopeTitle={alignmentScopeTitle} />}

      {/* CONTEXTUAL ACCORDION SECTIONS */}
      {visibleSectionIds.map((sectionId) => {
        const meta = ctx.sectionMeta[sectionId];
        const isOpen = openSections[sectionId];
        return (
          <InspectorAccordionSection
            key={sectionId}
            id={sectionId}
            title={meta.title}
            badge={resolveSectionBadge(sectionId)}
            isOpen={isOpen}
            onToggle={toggleSection}
          >
            {isOpen && renderSectionBody(sectionId)}
          </InspectorAccordionSection>
        );
      })}

      {contextMenu && (
        <StudioContextMenu
          position={contextMenu}
          ariaLabel="Inspector actions"
          entries={inspectorContextEntries}
          testId="inspector-context-menu"
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

/**
 * Root InspectorPanel MUST remain hook-free because unit tests invoke
 * `InspectorPanel(props)` directly as a plain function without Preact render context.
 */
export function InspectorPanel(props: InspectorPanelProps) {
  const {
    visible, width, isResizing, resizeHandleRef, nodeLogicSidebarActive = false,
    nodeLogicSidebarPortalRef, activeEditorId,
    selectedNode, selectedNodes, selectedCount, canRemoveFromCanvas,
    editingMasterComponent = null, renderIcon, onStartResize,
    onResizeDoubleClick, onResizeKeyDown, onCommitEdit, onHoverHint,
    onRemoveFromCanvas, onToggleComponentNodeLogic, onConvertToPath,
    onSimplifyPath, onQuickAdd, onInsertImageFiles, onDuplicateSelection,
    onCopySelection, studioActions, rigInspector, instanceRigPreview,
  } = props;

  const triggerImagePicker = () => {
    if (typeof document === 'undefined') return;
    (document.getElementById('folio-inspector-image-input') as HTMLInputElement | null)?.click();
  };
  const safeSelectedNodes = Array.isArray(selectedNodes) ? selectedNodes : [];
  const effectiveSelectedCount = Math.min(selectedCount, safeSelectedNodes.length);
  const showBoneInspector = Boolean(rigInspector?.active && (rigInspector.showBoneInspector ?? true));

  return (
    <aside
      class={`inspector-panel ${visible ? '' : 'is-hidden'}${nodeLogicSidebarActive ? ' is-node-logic-sidebar' : ''}`}
      aria-hidden={!visible}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onCommitEdit();
        }
      }}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          event.key === 'Enter' &&
          target.matches('input:not([type="checkbox"]):not([type="range"])') &&
          !target.classList.contains('folio-num-unit-input')
        ) {
          event.preventDefault();
          target.blur();
          onCommitEdit();
        }
      }}
      onMouseEnter={onHoverHint}
    >
      <div
        ref={resizeHandleRef}
        role="separator"
        aria-orientation="vertical"
        aria-label={nodeLogicSidebarActive ? "Resize Node Logic Inspector sidebar" : "Resize Inspector panel"}
        aria-valuenow={width}
        aria-valuemin={PANEL_RESIZE_CONSTRAINTS.inspector.minWidth}
        aria-valuemax={PANEL_RESIZE_CONSTRAINTS.inspector.maxWidth}
        tabIndex={visible ? 0 : -1}
        data-resize-panel="inspector"
        class={`panel-resize-handle panel-resize-handle-left ${isResizing ? 'is-active' : ''}`}
        title={nodeLogicSidebarActive ? "Drag to resize Node Logic Inspector sidebar (double-click to reset)" : "Drag to resize Inspector panel (double-click to reset)"}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => onStartResize('inspector', event)}
        onDblClick={(event) => onResizeDoubleClick('inspector', event)}
        onKeyDown={(event) => onResizeKeyDown('inspector', event)}
      />
      <div ref={nodeLogicSidebarPortalRef} class={`node-logic-right-sidebar-portal-host${nodeLogicSidebarActive ? '' : ' is-inactive'}`} data-testid="node-logic-right-sidebar-host" />
      {!nodeLogicSidebarActive && (
        <>
      <input
        id="folio-inspector-image-input"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          const fileList = event.currentTarget.files;
          if (fileList && fileList.length > 0 && onInsertImageFiles) {
            onInsertImageFiles(Array.from(fileList));
          }
          event.currentTarget.value = '';
        }}
      />
      <div class="panel-heading inspector-heading">
        <div>
          <span class="panel-kicker">{showBoneInspector ? 'RIG PROPERTIES' : 'PROPERTIES'}</span>
          <h2>Inspector</h2>
          <span class={`panel-context-indicator${showBoneInspector ? ' is-animation' : activeEditorId === 'component' ? ' is-component' : ''}`}>
            {showBoneInspector ? 'BONE RIG' : activeEditorId === 'component' ? 'COMPONENT CANVAS' : 'MAIN PAGE'}
          </span>
        </div>
        {!showBoneInspector && rigInspector?.active && rigInspector.onSwitchToBoneInspector && (
          <button
            type="button"
            class="bone-mini-btn is-accent"
            title="Switch back to selected Bone properties"
            onClick={rigInspector.onSwitchToBoneInspector}
          >
            Bone
          </button>
        )}
        {!showBoneInspector && selectedNode && canRemoveFromCanvas && (
          <button
            class="icon-button danger"
            title="Remove from Canvas only"
            aria-label="Remove from Canvas only"
            onClick={() => onRemoveFromCanvas(selectedNode.id)}
          >
            {renderIcon('trash')}
          </button>
        )}
      </div>

      {showBoneInspector && rigInspector ? (
        <Suspense fallback={<div class="panel-loading" role="status" aria-live="polite">Loading Rig inspector…</div>}>
          <BoneInspectorSection {...rigInspector} />
        </Suspense>
      ) : selectedNode ? (
        <>
          {instanceRigPreview && (
            <Suspense fallback={null}>
              <InstanceRigPreviewSection {...instanceRigPreview} />
            </Suspense>
          )}
          <InspectorSelectedNodeBody panel={props} selectedNode={selectedNode} />
        </>
      ) : effectiveSelectedCount > 1 ? (
        InspectorMultiSelectionView({
          activeEditorId, selectedNodes: safeSelectedNodes, scopedNodes: props.scopedNodes ?? safeSelectedNodes,
          effectiveSelectedCount, colorBlendMode: props.colorBlendMode,
          onChangeColorBlendMode: props.onChangeColorBlendMode,
          onDuplicateSelection, onCopySelection, onConvertToPath, onSimplifyPath, studioActions,
        })
      ) : (
        InspectorEmptyStateView({
          activeEditorId,
          editingMasterComponent,
          renderIcon,
          onUpdateMasterContract: props.onUpdateMasterContract,
          onToggleComponentNodeLogic,
          onQuickAdd,
          hasImageInsert: Boolean(onInsertImageFiles),
          onTriggerImagePicker: triggerImagePicker,
          runtimeNodeOverrides: props.runtimeNodeOverrides,
          runtimeExplicitNodeOverrides: props.runtimeExplicitNodeOverrides,
          focusedDocument: props.focusedDocument,
          onUpdatePageHeight: props.onUpdatePageHeight,
          onCommitEdit: props.onCommitEdit,
        })
      )}
        </>
      )}
    </aside>
  );
}
