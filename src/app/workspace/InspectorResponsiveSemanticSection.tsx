import { useEffect, useState } from 'preact/hooks';
import type {
  BreakpointId,
  DesignNode,
  FolioProject,
  ImageFitMode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutJustifyContent,
  LayoutSizingMode,
  NodePadding,
  ResponsiveNodeOverride,
  TextAlign,
  TextWrapMode,
} from '../../core/document/types';
import {
  countBreakpointOverrides,
  countTotalResponsiveOverrides,
  getEffectiveResponsiveSnapshot,
  patchBreakpointOverride,
  resetBreakpointField,
  resetSingleBreakpoint,
  type EditableBreakpointId,
  type ResponsiveFieldSource,
  type ResponsiveOverrideField,
} from './inspectorResponsiveHelpers';
import { NumericUnitInput, type NumericUnitPreset } from './NumericUnitInput';

export interface InspectorResponsiveSemanticSectionProps {
  selectedNode: DesignNode;
  parentNode?: DesignNode | null;
  activeBreakpoint: BreakpointId;
  project?: FolioProject;
  activePageId?: string;
  onSwitchBreakpoint?: (bp: BreakpointId) => void;
  onUpdateSelected: (patch: Partial<DesignNode>) => void;
  onApplyAutoLayout?: (containerId: string) => void;
  onCommitEdit: () => void;
}

const BREAKPOINTS: ReadonlyArray<{ id: BreakpointId; label: string; hint: string }> = [
  { id: 'desktop', label: 'Desktop', hint: 'Base' },
  { id: 'tablet', label: 'Tablet', hint: '≤768px' },
  { id: 'mobile', label: 'Mobile', hint: '≤390px' },
];

const SPACING_PRESETS: readonly NumericUnitPreset[] = [
  { label: '0 px', value: 0, unit: 'px' },
  { label: '8 px', value: 8, unit: 'px' },
  { label: '12 px', value: 12, unit: 'px' },
  { label: '16 px', value: 16, unit: 'px' },
  { label: '24 px', value: 24, unit: 'px' },
  { label: '32 px', value: 32, unit: 'px' },
];

const GRID_COL_PRESETS: readonly NumericUnitPreset[] = [
  { label: '1 col', value: 1 },
  { label: '2 cols', value: 2 },
  { label: '3 cols', value: 3 },
  { label: '4 cols', value: 4 },
  { label: '6 cols', value: 6 },
];

function formatSourceTag(source: ResponsiveFieldSource): string {
  if (source === 'overridden') return 'Override';
  if (source === 'inherited-tablet') return 'From Tablet';
  if (source === 'inherited-desktop') return 'From Desktop';
  return 'Base';
}

export function InspectorResponsiveSemanticSection({
  selectedNode,
  parentNode = null,
  activeBreakpoint,
  onSwitchBreakpoint,
  onUpdateSelected,
  onCommitEdit,
}: InspectorResponsiveSemanticSectionProps) {
  const [selectedBp, setSelectedBp] = useState<BreakpointId>(activeBreakpoint);
  const [showPerSidePadding, setShowPerSidePadding] = useState(false);

  useEffect(() => {
    setSelectedBp(activeBreakpoint);
  }, [activeBreakpoint]);

  const totalOverrides = countTotalResponsiveOverrides(selectedNode.responsive);
  const tabletCount = countBreakpointOverrides(selectedNode.responsive, 'tablet');
  const mobileCount = countBreakpointOverrides(selectedNode.responsive, 'mobile');

  const snapshot = getEffectiveResponsiveSnapshot(selectedNode, selectedBp);
  const isContainerLayout = Boolean(selectedNode.layout && selectedNode.layout.mode !== 'none');
  const isFlexContainer = selectedNode.layout?.mode === 'flex';
  const isGridContainer = selectedNode.layout?.mode === 'grid';
  const parentLayoutMode = parentNode?.layout?.mode ?? 'none';
  const isAutoLayoutChild = parentLayoutMode === 'flex' || parentLayoutMode === 'grid';
  const isTextNode = selectedNode.type === 'text';
  const isImageNode = selectedNode.type === 'image';

  const commitResponsive = (nextResponsive: DesignNode['responsive'], commit = true) => {
    onUpdateSelected({ responsive: nextResponsive });
    if (commit) onCommitEdit();
  };

  const applyFieldOverride = (
    bp: EditableBreakpointId,
    patch: Partial<ResponsiveNodeOverride>,
    commit = true,
  ) => {
    const next = patchBreakpointOverride(selectedNode.responsive, bp, patch);
    commitResponsive(next, commit);
  };

  const resetField = (bp: EditableBreakpointId, field: ResponsiveOverrideField) => {
    const next = resetBreakpointField(selectedNode.responsive, bp, field);
    commitResponsive(next, true);
  };

  const handleSelectBreakpoint = (bp: BreakpointId) => {
    setSelectedBp(bp);
    onSwitchBreakpoint?.(bp);
  };

  const toggleBreakpointVisibility = (bp: BreakpointId) => {
    if (bp === 'desktop') {
      onUpdateSelected({ visible: !selectedNode.visible });
      onCommitEdit();
      return;
    }
    const bpSnap = getEffectiveResponsiveSnapshot(selectedNode, bp);
    applyFieldOverride(bp, { visible: !bpSnap.visible.value }, true);
  };

  const editableBp: EditableBreakpointId | null = selectedBp === 'desktop' ? null : selectedBp;
  const activeBpOverrideCount = editableBp
    ? countBreakpointOverrides(selectedNode.responsive, editableBp)
    : 0;

  return (
    <div class="folio-responsive-semantic-stack" data-testid="inspector-responsive-section">
      {/* BREAKPOINT SWITCHER & VISIBILITY MATRIX */}
      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">Breakpoints</span>
          {totalOverrides > 0 && (
            <button
              type="button"
              class="folio-chip-btn"
              data-testid="responsive-reset-all-btn"
              title="Reset all Tablet and Mobile overrides back to Desktop"
              onClick={() => commitResponsive(undefined, true)}
            >
              Reset All ({totalOverrides})
            </button>
          )}
        </div>
        <div class="folio-bp-grid" role="group" aria-label="Breakpoint visibility and overrides">
          {BREAKPOINTS.map((bp) => {
            const bpSnap = getEffectiveResponsiveSnapshot(selectedNode, bp.id);
            const isVis = bpSnap.visible.value;
            const overrideCount =
              bp.id === 'desktop' ? 0 : countBreakpointOverrides(selectedNode.responsive, bp.id);
            const isCurrentBp = selectedBp === bp.id;
            return (
              <div
                key={bp.id}
                class={`folio-bp-card${isCurrentBp ? ' is-current' : ''}`}
                data-testid={`responsive-bp-card-${bp.id}`}
              >
                <button
                  type="button"
                  class="folio-bp-name-btn"
                  data-testid={`responsive-bp-tab-${bp.id}`}
                  aria-pressed={isCurrentBp}
                  title={`Edit ${bp.label} (${bp.hint}) overrides`}
                  onClick={() => handleSelectBreakpoint(bp.id)}
                >
                  {overrideCount > 0 && <span class="folio-override-dot" aria-hidden="true" />}
                  <span>{bp.label}</span>
                  {overrideCount > 0 && (
                    <span class="folio-bp-count-badge" aria-label={`${overrideCount} overrides`}>
                      {overrideCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  class={`folio-bp-vis-btn${isVis ? ' is-visible' : ' is-hidden'}`}
                  data-testid={`responsive-bp-vis-${bp.id}`}
                  aria-label={`Toggle ${bp.label} visibility`}
                  onClick={() => toggleBreakpointVisibility(bp.id)}
                >
                  {isVis ? 'Show' : 'Hide'}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* DESKTOP BASE SUMMARY */}
      {!editableBp ? (
        <div class="folio-bp-override-panel" data-testid="responsive-desktop-summary">
          <div class="folio-bp-panel-header">
            <span class="folio-prop-label">Desktop (Base)</span>
            <span class="folio-context-pill">Default Source</span>
          </div>
          <p class="folio-field-hint">
            Desktop defines the base layout. Select <strong>Tablet</strong> or{' '}
            <strong>Mobile</strong> above to override visibility, size, or layout without
            affecting Desktop.
          </p>
          <div class="folio-bp-summary-list">
            <div class="folio-bp-summary-row">
              <span>Tablet overrides</span>
              <strong>{tabletCount > 0 ? `${tabletCount} active` : 'Inherits Desktop'}</strong>
            </div>
            <div class="folio-bp-summary-row">
              <span>Mobile overrides</span>
              <strong>
                {mobileCount > 0
                  ? `${mobileCount} active`
                  : tabletCount > 0
                    ? 'Inherits Tablet'
                    : 'Inherits Desktop'}
              </strong>
            </div>
          </div>
        </div>
      ) : (
        /* TABLET / MOBILE OVERRIDE EDITOR */
        <div class="folio-bp-override-panel" data-testid={`responsive-editor-${editableBp}`}>
          <div class="folio-bp-panel-header">
            <span class="folio-prop-label">
              {editableBp === 'tablet' ? 'Tablet Overrides (≤768px)' : 'Mobile Overrides (≤390px)'}
            </span>
            {activeBpOverrideCount > 0 ? (
              <button
                type="button"
                class="folio-chip-btn"
                data-testid="responsive-reset-breakpoint-btn"
                title={`Reset all ${editableBp} overrides without touching other breakpoints`}
                onClick={() =>
                  commitResponsive(resetSingleBreakpoint(selectedNode.responsive, editableBp), true)
                }
              >
                Reset {editableBp === 'tablet' ? 'Tablet' : 'Mobile'}
              </button>
            ) : (
              <span class="folio-context-pill">
                {editableBp === 'mobile' && tabletCount > 0
                  ? 'Inherits Tablet'
                  : 'Inherits Desktop'}
              </span>
            )}
          </div>

          {/* 1. VISIBILITY OVERRIDE */}
          <div class="folio-bp-field-block">
            <div class="folio-bp-field-header">
              <span class="framer-mini-kicker">
                {snapshot.visible.isOverriddenHere && (
                  <span class="folio-override-dot" aria-hidden="true" />
                )}
                Visibility
              </span>
              <span class="folio-bp-source-tag">{formatSourceTag(snapshot.visible.source)}</span>
            </div>
            <div
              class="framer-seg-row cols-3"
              role="group"
              aria-label={`${editableBp} visibility override`}
            >
              <button
                type="button"
                class={`framer-seg-btn${!snapshot.visible.isOverriddenHere ? ' is-active' : ''}`}
                aria-pressed={!snapshot.visible.isOverriddenHere}
                data-testid={`responsive-vis-inherit-${editableBp}`}
                onClick={() => resetField(editableBp, 'visible')}
              >
                Inherit
              </button>
              <button
                type="button"
                class={`framer-seg-btn${
                  snapshot.visible.isOverriddenHere && snapshot.visible.value ? ' is-active' : ''
                }`}
                aria-pressed={snapshot.visible.isOverriddenHere && snapshot.visible.value}
                data-testid={`responsive-vis-show-${editableBp}`}
                onClick={() => applyFieldOverride(editableBp, { visible: true }, true)}
              >
                Show
              </button>
              <button
                type="button"
                class={`framer-seg-btn${
                  snapshot.visible.isOverriddenHere && !snapshot.visible.value ? ' is-active' : ''
                }`}
                aria-pressed={snapshot.visible.isOverriddenHere && !snapshot.visible.value}
                data-testid={`responsive-vis-hide-${editableBp}`}
                onClick={() => applyFieldOverride(editableBp, { visible: false }, true)}
              >
                Hide
              </button>
            </div>
          </div>

          {/* 2. WIDTH & HEIGHT OVERRIDES */}
          <div class="folio-bp-field-block">
            <div class="folio-bp-field-header">
              <span class="framer-mini-kicker">
                {(snapshot.width.isOverriddenHere || snapshot.height.isOverriddenHere) && (
                  <span class="folio-override-dot" aria-hidden="true" />
                )}
                Dimensions
              </span>
              <div class="folio-bp-field-actions">
                <span class="folio-bp-source-tag">
                  {formatSourceTag(
                    snapshot.width.isOverriddenHere || snapshot.height.isOverriddenHere
                      ? 'overridden'
                      : snapshot.width.source === 'inherited-tablet' ||
                          snapshot.height.source === 'inherited-tablet'
                        ? 'inherited-tablet'
                        : snapshot.width.source,
                  )}
                </span>
                {snapshot.width.isOverriddenHere && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid={`responsive-reset-width-${editableBp}`}
                    title="Reset Width override to inherit"
                    onClick={() => resetField(editableBp, 'width')}
                  >
                    ↺ W
                  </button>
                )}
                {snapshot.height.isOverriddenHere && (
                  <button
                    type="button"
                    class="folio-bp-reset-btn"
                    data-testid={`responsive-reset-height-${editableBp}`}
                    title="Reset Height override to inherit"
                    onClick={() => resetField(editableBp, 'height')}
                  >
                    ↺ H
                  </button>
                )}
              </div>
            </div>
            <div class="folio-dual-grid">
              <NumericUnitInput
                label="W"
                ariaLabel={`${editableBp} width override`}
                value={snapshot.width.value}
                unit="px"
                units={['px']}
                min={1}
                max={4000}
                step={2}
                onPreview={(p) => applyFieldOverride(editableBp, { width: p.value }, false)}
                onChange={(p) => applyFieldOverride(editableBp, { width: p.value }, true)}
              />
              <NumericUnitInput
                label="H"
                ariaLabel={`${editableBp} height override`}
                value={snapshot.height.value}
                unit="px"
                units={['px']}
                min={1}
                max={4000}
                step={2}
                onPreview={(p) => applyFieldOverride(editableBp, { height: p.value }, false)}
                onChange={(p) => applyFieldOverride(editableBp, { height: p.value }, true)}
              />
            </div>
          </div>

          {/* 3. CONTAINER AUTO-LAYOUT OVERRIDES (DIRECTION / GRID COLS / GAP / PADDING) */}
          {isContainerLayout && (
            <>
              {isFlexContainer && (
                <div class="folio-bp-field-block">
                  <div class="folio-bp-field-header">
                    <span class="framer-mini-kicker">
                      {snapshot.layoutDirection.isOverriddenHere && (
                        <span class="folio-override-dot" aria-hidden="true" />
                      )}
                      Stack Direction
                    </span>
                    <div class="folio-bp-field-actions">
                      <span class="folio-bp-source-tag">
                        {formatSourceTag(snapshot.layoutDirection.source)}
                      </span>
                      {snapshot.layoutDirection.isOverriddenHere && (
                        <button
                          type="button"
                          class="folio-bp-reset-btn"
                          data-testid={`responsive-reset-direction-${editableBp}`}
                          title="Reset Direction override to inherit"
                          onClick={() => resetField(editableBp, 'layoutDirection')}
                        >
                          ↺
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    class="framer-seg-row cols-4"
                    role="group"
                    aria-label={`${editableBp} stack direction`}
                  >
                    {(
                      [
                        { value: 'row', label: '→ Row' },
                        { value: 'column', label: '↓ Col' },
                        { value: 'row-reverse', label: '← Rev' },
                        { value: 'column-reverse', label: '↑ Rev' },
                      ] as const
                    ).map((dir) => (
                      <button
                        key={dir.value}
                        type="button"
                        class={`framer-seg-btn${
                          snapshot.layoutDirection.value === dir.value ? ' is-active' : ''
                        }`}
                        aria-pressed={snapshot.layoutDirection.value === dir.value}
                        data-testid={`responsive-dir-${dir.value}-${editableBp}`}
                        onClick={() =>
                          applyFieldOverride(
                            editableBp,
                            { layoutDirection: dir.value as LayoutDirection },
                            true,
                          )
                        }
                      >
                        {dir.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isGridContainer && (
                <div class="folio-bp-field-block">
                  <div class="folio-bp-field-header">
                    <span class="framer-mini-kicker">
                      {snapshot.gridColumns.isOverriddenHere && (
                        <span class="folio-override-dot" aria-hidden="true" />
                      )}
                      Grid Columns
                    </span>
                    <div class="folio-bp-field-actions">
                      <span class="folio-bp-source-tag">
                        {formatSourceTag(snapshot.gridColumns.source)}
                      </span>
                      {snapshot.gridColumns.isOverriddenHere && (
                        <button
                          type="button"
                          class="folio-bp-reset-btn"
                          data-testid={`responsive-reset-gridColumns-${editableBp}`}
                          title="Reset Grid Columns override to inherit"
                          onClick={() => resetField(editableBp, 'gridColumns')}
                        >
                          ↺
                        </button>
                      )}
                    </div>
                  </div>
                  <NumericUnitInput
                    label="Cols"
                    ariaLabel={`${editableBp} grid columns override`}
                    value={snapshot.gridColumns.value}
                    unit=""
                    units={['']}
                    presets={GRID_COL_PRESETS}
                    min={1}
                    max={12}
                    step={1}
                    precision={0}
                    onPreview={(p) =>
                      applyFieldOverride(
                        editableBp,
                        { gridColumns: Math.max(1, Math.round(p.value)) },
                        false,
                      )
                    }
                    onChange={(p) =>
                      applyFieldOverride(
                        editableBp,
                        { gridColumns: Math.max(1, Math.round(p.value)) },
                        true,
                      )
                    }
                  />
                </div>
              )}

              {/* GAP OVERRIDE */}
              <div class="folio-bp-field-block">
                <div class="folio-bp-field-header">
                  <span class="framer-mini-kicker">
                    {snapshot.gap.isOverriddenHere && (
                      <span class="folio-override-dot" aria-hidden="true" />
                    )}
                    Gap
                  </span>
                  <div class="folio-bp-field-actions">
                    <span class="folio-bp-source-tag">{formatSourceTag(snapshot.gap.source)}</span>
                    {snapshot.gap.isOverriddenHere && (
                      <button
                        type="button"
                        class="folio-bp-reset-btn"
                        data-testid={`responsive-reset-gap-${editableBp}`}
                        title="Reset Gap override to inherit"
                        onClick={() => resetField(editableBp, 'gap')}
                      >
                        ↺
                      </button>
                    )}
                  </div>
                </div>
                <NumericUnitInput
                  label="Gap"
                  ariaLabel={`${editableBp} gap override`}
                  value={snapshot.gap.value}
                  unit="px"
                  units={['px']}
                  presets={SPACING_PRESETS}
                  min={0}
                  max={256}
                  step={2}
                  onPreview={(p) => applyFieldOverride(editableBp, { gap: p.value }, false)}
                  onChange={(p) => applyFieldOverride(editableBp, { gap: p.value }, true)}
                />
              </div>

              {/* PADDING OVERRIDE */}
              <div class="folio-bp-field-block">
                <div class="folio-bp-field-header">
                  <span class="framer-mini-kicker">
                    {snapshot.padding.isOverriddenHere && (
                      <span class="folio-override-dot" aria-hidden="true" />
                    )}
                    Padding
                  </span>
                  <div class="folio-bp-field-actions">
                    <span class="folio-bp-source-tag">
                      {formatSourceTag(snapshot.padding.source)}
                    </span>
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      onClick={() => setShowPerSidePadding((prev) => !prev)}
                    >
                      {showPerSidePadding ? 'Uniform' : 'T/R/B/L'}
                    </button>
                    {snapshot.padding.isOverriddenHere && (
                      <button
                        type="button"
                        class="folio-bp-reset-btn"
                        data-testid={`responsive-reset-padding-${editableBp}`}
                        title="Reset Padding override to inherit"
                        onClick={() => resetField(editableBp, 'padding')}
                      >
                        ↺
                      </button>
                    )}
                  </div>
                </div>

                {!showPerSidePadding ? (
                  <NumericUnitInput
                    label="Pad"
                    ariaLabel={`${editableBp} uniform padding override`}
                    value={snapshot.padding.value.top}
                    unit="px"
                    units={['px']}
                    presets={SPACING_PRESETS}
                    min={0}
                    max={256}
                    step={2}
                    onPreview={(p) =>
                      applyFieldOverride(
                        editableBp,
                        { padding: { top: p.value, right: p.value, bottom: p.value, left: p.value } },
                        false,
                      )
                    }
                    onChange={(p) =>
                      applyFieldOverride(
                        editableBp,
                        { padding: { top: p.value, right: p.value, bottom: p.value, left: p.value } },
                        true,
                      )
                    }
                  />
                ) : (
                  <div class="folio-dual-grid">
                    {(
                      [
                        { key: 'top', label: 'T', aria: `${editableBp} padding top` },
                        { key: 'right', label: 'R', aria: `${editableBp} padding right` },
                        { key: 'bottom', label: 'B', aria: `${editableBp} padding bottom` },
                        { key: 'left', label: 'L', aria: `${editableBp} padding left` },
                      ] as const
                    ).map((side) => (
                      <NumericUnitInput
                        key={side.key}
                        label={side.label}
                        ariaLabel={side.aria}
                        value={snapshot.padding.value[side.key]}
                        unit="px"
                        units={['px']}
                        min={0}
                        max={256}
                        step={2}
                        onPreview={(p) => {
                          const nextPad: NodePadding = {
                            ...snapshot.padding.value,
                            [side.key]: p.value,
                          };
                          applyFieldOverride(editableBp, { padding: nextPad }, false);
                        }}
                        onChange={(p) => {
                          const nextPad: NodePadding = {
                            ...snapshot.padding.value,
                            [side.key]: p.value,
                          };
                          applyFieldOverride(editableBp, { padding: nextPad }, true);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* CONTAINER WRAP (FLEX) & ALIGNMENT */}
              {isFlexContainer && (
                <div class="folio-bp-field-block">
                  <div class="folio-bp-field-header">
                    <span class="framer-mini-kicker">
                      {snapshot.layoutWrap.isOverriddenHere && (
                        <span class="folio-override-dot" aria-hidden="true" />
                      )}
                      Wrap
                    </span>
                    <div class="folio-bp-field-actions">
                      <span class="folio-bp-source-tag">
                        {formatSourceTag(snapshot.layoutWrap.source)}
                      </span>
                      {snapshot.layoutWrap.isOverriddenHere && (
                        <button
                          type="button"
                          class="folio-bp-reset-btn"
                          data-testid={`responsive-reset-wrap-${editableBp}`}
                          title="Reset Wrap override to inherit"
                          onClick={() => resetField(editableBp, 'layoutWrap')}
                        >
                          ↺
                        </button>
                      )}
                    </div>
                  </div>
                  <div class="framer-seg-row cols-2" role="group" aria-label={`${editableBp} flex wrap`}>
                    <button
                      type="button"
                      class={`framer-seg-btn${snapshot.layoutWrap.value === 'nowrap' ? ' is-active' : ''}`}
                      aria-pressed={snapshot.layoutWrap.value === 'nowrap'}
                      data-testid={`responsive-wrap-off-${editableBp}`}
                      onClick={() => applyFieldOverride(editableBp, { layoutWrap: 'nowrap' }, true)}
                    >
                      No Wrap
                    </button>
                    <button
                      type="button"
                      class={`framer-seg-btn${snapshot.layoutWrap.value === 'wrap' ? ' is-active' : ''}`}
                      aria-pressed={snapshot.layoutWrap.value === 'wrap'}
                      data-testid={`responsive-wrap-on-${editableBp}`}
                      onClick={() => applyFieldOverride(editableBp, { layoutWrap: 'wrap' }, true)}
                    >
                      Wrap
                    </button>
                  </div>
                </div>
              )}

              <div class="folio-bp-field-block">
                <div class="folio-bp-field-header">
                  <span class="framer-mini-kicker">
                    {(snapshot.justifyContent.isOverriddenHere ||
                      snapshot.alignItems.isOverriddenHere) && (
                      <span class="folio-override-dot" aria-hidden="true" />
                    )}
                    Justify &amp; Align
                  </span>
                  <div class="folio-bp-field-actions">
                    <span class="folio-bp-source-tag">
                      {formatSourceTag(
                        snapshot.justifyContent.isOverriddenHere ||
                          snapshot.alignItems.isOverriddenHere
                          ? 'overridden'
                          : snapshot.justifyContent.source === 'inherited-tablet' ||
                              snapshot.alignItems.source === 'inherited-tablet'
                            ? 'inherited-tablet'
                            : snapshot.justifyContent.source,
                      )}
                    </span>
                    {snapshot.justifyContent.isOverriddenHere && (
                      <button
                        type="button"
                        class="folio-bp-reset-btn"
                        data-testid={`responsive-reset-justify-${editableBp}`}
                        title="Reset Justify override to inherit"
                        onClick={() => resetField(editableBp, 'justifyContent')}
                      >
                        ↺ J
                      </button>
                    )}
                    {snapshot.alignItems.isOverriddenHere && (
                      <button
                        type="button"
                        class="folio-bp-reset-btn"
                        data-testid={`responsive-reset-align-${editableBp}`}
                        title="Reset Align override to inherit"
                        onClick={() => resetField(editableBp, 'alignItems')}
                      >
                        ↺ A
                      </button>
                    )}
                  </div>
                </div>
                <div class="folio-dual-grid">
                  <select
                    class="select-field"
                    aria-label={`${editableBp} justify content`}
                    data-testid={`responsive-justify-${editableBp}`}
                    value={snapshot.justifyContent.value}
                    onChange={(event) =>
                      applyFieldOverride(
                        editableBp,
                        { justifyContent: event.currentTarget.value as LayoutJustifyContent },
                        true,
                      )
                    }
                  >
                    <option value="start">Justify: Start</option>
                    <option value="center">Justify: Center</option>
                    <option value="end">Justify: End</option>
                    <option value="space-between">Justify: Between</option>
                  </select>
                  <select
                    class="select-field"
                    aria-label={`${editableBp} align items`}
                    data-testid={`responsive-align-${editableBp}`}
                    value={snapshot.alignItems.value}
                    onChange={(event) =>
                      applyFieldOverride(
                        editableBp,
                        { alignItems: event.currentTarget.value as LayoutAlignItems },
                        true,
                      )
                    }
                  >
                    <option value="start">Align: Start</option>
                    <option value="center">Align: Center</option>
                    <option value="end">Align: End</option>
                    <option value="stretch">Align: Stretch</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {/* 4. AUTO-LAYOUT CHILD OVERRIDES (FLEX / GRID PARENT) */}
          {isAutoLayoutChild && (
            <div class="folio-bp-field-block" data-testid={`responsive-child-block-${editableBp}`}>
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {(snapshot.widthMode.isOverriddenHere ||
                    snapshot.heightMode.isOverriddenHere ||
                    snapshot.alignSelf.isOverriddenHere ||
                    snapshot.flexGrow.isOverriddenHere ||
                    snapshot.gridColumnSpan.isOverriddenHere ||
                    snapshot.gridRowSpan.isOverriddenHere) && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  {parentLayoutMode === 'grid' ? 'Grid Item' : 'Flex Child'}
                </span>
                <div class="folio-bp-field-actions">
                  <span class="folio-bp-source-tag">
                    {formatSourceTag(
                      snapshot.widthMode.isOverriddenHere ||
                        snapshot.heightMode.isOverriddenHere ||
                        snapshot.alignSelf.isOverriddenHere ||
                        snapshot.flexGrow.isOverriddenHere ||
                        snapshot.gridColumnSpan.isOverriddenHere ||
                        snapshot.gridRowSpan.isOverriddenHere
                        ? 'overridden'
                        : snapshot.widthMode.source === 'inherited-tablet' ||
                            snapshot.heightMode.source === 'inherited-tablet' ||
                            snapshot.alignSelf.source === 'inherited-tablet'
                          ? 'inherited-tablet'
                          : 'inherited-desktop',
                    )}
                  </span>
                </div>
              </div>

              <div class="folio-dual-grid">
                <select
                  class="select-field"
                  aria-label={`${editableBp} width mode`}
                  data-testid={`responsive-width-mode-${editableBp}`}
                  value={snapshot.widthMode.value}
                  onChange={(event) =>
                    applyFieldOverride(
                      editableBp,
                      { widthMode: event.currentTarget.value as LayoutSizingMode },
                      true,
                    )
                  }
                >
                  <option value="fixed">W: Fixed</option>
                  <option value="hug">W: Hug</option>
                  <option value="fill">W: Fill</option>
                </select>
                <select
                  class="select-field"
                  aria-label={`${editableBp} height mode`}
                  data-testid={`responsive-height-mode-${editableBp}`}
                  value={snapshot.heightMode.value}
                  onChange={(event) =>
                    applyFieldOverride(
                      editableBp,
                      { heightMode: event.currentTarget.value as LayoutSizingMode },
                      true,
                    )
                  }
                >
                  <option value="fixed">H: Fixed</option>
                  <option value="hug">H: Hug</option>
                  <option value="fill">H: Fill</option>
                </select>
              </div>

              <div class="folio-dual-grid">
                <select
                  class="select-field"
                  aria-label={`${editableBp} align self`}
                  data-testid={`responsive-align-self-${editableBp}`}
                  value={snapshot.alignSelf.value}
                  onChange={(event) =>
                    applyFieldOverride(
                      editableBp,
                      { alignSelf: event.currentTarget.value as 'auto' | LayoutAlignItems },
                      true,
                    )
                  }
                >
                  <option value="auto">Self: Auto</option>
                  <option value="start">Self: Start</option>
                  <option value="center">Self: Center</option>
                  <option value="end">Self: End</option>
                  <option value="stretch">Self: Stretch</option>
                </select>
                {parentLayoutMode === 'flex' ? (
                  <NumericUnitInput
                    label="Grow"
                    ariaLabel={`${editableBp} flex grow override`}
                    value={snapshot.flexGrow.value}
                    unit=""
                    units={['']}
                    min={0}
                    max={12}
                    step={1}
                    precision={0}
                    onChange={(p) =>
                      applyFieldOverride(editableBp, { flexGrow: Math.max(0, p.value) }, true)
                    }
                  />
                ) : (
                  <NumericUnitInput
                    label="Col"
                    ariaLabel={`${editableBp} grid column span override`}
                    value={snapshot.gridColumnSpan.value}
                    unit=""
                    units={['']}
                    min={1}
                    max={12}
                    step={1}
                    precision={0}
                    onChange={(p) =>
                      applyFieldOverride(
                        editableBp,
                        { gridColumnSpan: Math.max(1, Math.round(p.value)) },
                        true,
                      )
                    }
                  />
                )}
              </div>

              {parentLayoutMode === 'grid' && (
                <NumericUnitInput
                  label="Row Span"
                  ariaLabel={`${editableBp} grid row span override`}
                  value={snapshot.gridRowSpan.value}
                  unit=""
                  units={['']}
                  min={1}
                  max={12}
                  step={1}
                  precision={0}
                  onChange={(p) =>
                    applyFieldOverride(
                      editableBp,
                      { gridRowSpan: Math.max(1, Math.round(p.value)) },
                      true,
                    )
                  }
                />
              )}

              {(snapshot.widthMode.isOverriddenHere ||
                snapshot.heightMode.isOverriddenHere ||
                snapshot.alignSelf.isOverriddenHere ||
                snapshot.flexGrow.isOverriddenHere ||
                snapshot.gridColumnSpan.isOverriddenHere ||
                snapshot.gridRowSpan.isOverriddenHere) && (
                <div class="folio-bp-field-actions">
                  {snapshot.widthMode.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-widthMode-${editableBp}`}
                      onClick={() => resetField(editableBp, 'widthMode')}
                    >
                      ↺ W Mode
                    </button>
                  )}
                  {snapshot.heightMode.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-heightMode-${editableBp}`}
                      onClick={() => resetField(editableBp, 'heightMode')}
                    >
                      ↺ H Mode
                    </button>
                  )}
                  {snapshot.alignSelf.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-alignSelf-${editableBp}`}
                      onClick={() => resetField(editableBp, 'alignSelf')}
                    >
                      ↺ Self
                    </button>
                  )}
                  {snapshot.flexGrow.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-flexGrow-${editableBp}`}
                      onClick={() => resetField(editableBp, 'flexGrow')}
                    >
                      ↺ Grow
                    </button>
                  )}
                  {snapshot.gridColumnSpan.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-gridColumnSpan-${editableBp}`}
                      onClick={() => resetField(editableBp, 'gridColumnSpan')}
                    >
                      ↺ Col
                    </button>
                  )}
                  {snapshot.gridRowSpan.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-gridRowSpan-${editableBp}`}
                      onClick={() => resetField(editableBp, 'gridRowSpan')}
                    >
                      ↺ Row
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 5. TYPOGRAPHY OVERRIDES (TEXT NODES ONLY) */}
          {isTextNode && (
            <div class="folio-bp-field-block" data-testid={`responsive-typography-block-${editableBp}`}>
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {(snapshot.fontSize.isOverriddenHere ||
                    snapshot.lineHeight.isOverriddenHere ||
                    snapshot.letterSpacing.isOverriddenHere ||
                    snapshot.textAlign.isOverriddenHere ||
                    snapshot.textWrap.isOverriddenHere) && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  Typography
                </span>
                <div class="folio-bp-field-actions">
                  <span class="folio-bp-source-tag">
                    {formatSourceTag(
                      snapshot.fontSize.isOverriddenHere ||
                        snapshot.lineHeight.isOverriddenHere ||
                        snapshot.letterSpacing.isOverriddenHere ||
                        snapshot.textAlign.isOverriddenHere ||
                        snapshot.textWrap.isOverriddenHere
                        ? 'overridden'
                        : snapshot.fontSize.source === 'inherited-tablet' ||
                            snapshot.textAlign.source === 'inherited-tablet'
                          ? 'inherited-tablet'
                          : 'inherited-desktop',
                    )}
                  </span>
                </div>
              </div>

              <div class="folio-dual-grid">
                <NumericUnitInput
                  label="Size"
                  ariaLabel={`${editableBp} font size override`}
                  value={snapshot.fontSize.value}
                  unit="px"
                  units={['px']}
                  min={8}
                  max={256}
                  step={1}
                  onPreview={(p) => applyFieldOverride(editableBp, { fontSize: p.value }, false)}
                  onChange={(p) => applyFieldOverride(editableBp, { fontSize: p.value }, true)}
                />
                <NumericUnitInput
                  label="LH"
                  ariaLabel={`${editableBp} line height override`}
                  value={snapshot.lineHeight.value}
                  unit=""
                  units={['']}
                  min={0.8}
                  max={4}
                  step={0.05}
                  precision={2}
                  onPreview={(p) => applyFieldOverride(editableBp, { lineHeight: p.value }, false)}
                  onChange={(p) => applyFieldOverride(editableBp, { lineHeight: p.value }, true)}
                />
              </div>

              <div class="folio-dual-grid">
                <NumericUnitInput
                  label="Track"
                  ariaLabel={`${editableBp} letter spacing override`}
                  value={snapshot.letterSpacing.value}
                  unit="px"
                  units={['px']}
                  min={-10}
                  max={40}
                  step={0.5}
                  precision={1}
                  allowNegative
                  onPreview={(p) =>
                    applyFieldOverride(editableBp, { letterSpacing: p.value }, false)
                  }
                  onChange={(p) =>
                    applyFieldOverride(editableBp, { letterSpacing: p.value }, true)
                  }
                />
                <select
                  class="select-field"
                  aria-label={`${editableBp} text wrap`}
                  data-testid={`responsive-text-wrap-${editableBp}`}
                  value={snapshot.textWrap.value}
                  onChange={(event) =>
                    applyFieldOverride(
                      editableBp,
                      { textWrap: event.currentTarget.value as TextWrapMode },
                      true,
                    )
                  }
                >
                  <option value="wrap">Wrap</option>
                  <option value="nowrap">No Wrap</option>
                </select>
              </div>

              <div
                class="framer-seg-row cols-3"
                role="group"
                aria-label={`${editableBp} text align override`}
              >
                {(['left', 'center', 'right'] as TextAlign[]).map((align) => (
                  <button
                    key={align}
                    type="button"
                    class={`framer-seg-btn${snapshot.textAlign.value === align ? ' is-active' : ''}`}
                    aria-pressed={snapshot.textAlign.value === align}
                    data-testid={`responsive-text-align-${align}-${editableBp}`}
                    onClick={() => applyFieldOverride(editableBp, { textAlign: align }, true)}
                  >
                    {align === 'left' ? 'Left' : align === 'center' ? 'Center' : 'Right'}
                  </button>
                ))}
              </div>

              {(snapshot.fontSize.isOverriddenHere ||
                snapshot.lineHeight.isOverriddenHere ||
                snapshot.letterSpacing.isOverriddenHere ||
                snapshot.textAlign.isOverriddenHere ||
                snapshot.textWrap.isOverriddenHere) && (
                <div class="folio-bp-field-actions">
                  {snapshot.fontSize.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-fontSize-${editableBp}`}
                      onClick={() => resetField(editableBp, 'fontSize')}
                    >
                      ↺ Size
                    </button>
                  )}
                  {snapshot.lineHeight.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-lineHeight-${editableBp}`}
                      onClick={() => resetField(editableBp, 'lineHeight')}
                    >
                      ↺ LH
                    </button>
                  )}
                  {snapshot.letterSpacing.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-letterSpacing-${editableBp}`}
                      onClick={() => resetField(editableBp, 'letterSpacing')}
                    >
                      ↺ Track
                    </button>
                  )}
                  {snapshot.textAlign.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-textAlign-${editableBp}`}
                      onClick={() => resetField(editableBp, 'textAlign')}
                    >
                      ↺ Align
                    </button>
                  )}
                  {snapshot.textWrap.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-textWrap-${editableBp}`}
                      onClick={() => resetField(editableBp, 'textWrap')}
                    >
                      ↺ Wrap
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 6. IMAGE FIT & FOCAL POSITION OVERRIDES (IMAGE NODES ONLY) */}
          {isImageNode && (
            <div class="folio-bp-field-block" data-testid={`responsive-image-block-${editableBp}`}>
              <div class="folio-bp-field-header">
                <span class="framer-mini-kicker">
                  {(snapshot.objectFit.isOverriddenHere ||
                    snapshot.objectPositionX.isOverriddenHere ||
                    snapshot.objectPositionY.isOverriddenHere) && (
                    <span class="folio-override-dot" aria-hidden="true" />
                  )}
                  Image Fit &amp; Focal Point
                </span>
                <div class="folio-bp-field-actions">
                  <span class="folio-bp-source-tag">
                    {formatSourceTag(
                      snapshot.objectFit.isOverriddenHere ||
                        snapshot.objectPositionX.isOverriddenHere ||
                        snapshot.objectPositionY.isOverriddenHere
                        ? 'overridden'
                        : snapshot.objectFit.source === 'inherited-tablet' ||
                            snapshot.objectPositionX.source === 'inherited-tablet'
                          ? 'inherited-tablet'
                          : 'inherited-desktop',
                    )}
                  </span>
                </div>
              </div>

              <div
                class="framer-seg-row cols-3"
                role="group"
                aria-label={`${editableBp} image fit override`}
              >
                {(['cover', 'contain', 'fill'] as ImageFitMode[]).map((fit) => (
                  <button
                    key={fit}
                    type="button"
                    class={`framer-seg-btn${snapshot.objectFit.value === fit ? ' is-active' : ''}`}
                    aria-pressed={snapshot.objectFit.value === fit}
                    data-testid={`responsive-object-fit-${fit}-${editableBp}`}
                    onClick={() => applyFieldOverride(editableBp, { objectFit: fit }, true)}
                  >
                    {fit === 'cover' ? 'Cover' : fit === 'contain' ? 'Contain' : 'Fill'}
                  </button>
                ))}
              </div>

              <div class="folio-dual-grid">
                <NumericUnitInput
                  label="Focal X"
                  ariaLabel={`${editableBp} image focal X override`}
                  value={snapshot.objectPositionX.value}
                  unit="%"
                  units={['%']}
                  min={0}
                  max={100}
                  step={5}
                  onPreview={(p) =>
                    applyFieldOverride(editableBp, { objectPositionX: p.value }, false)
                  }
                  onChange={(p) =>
                    applyFieldOverride(editableBp, { objectPositionX: p.value }, true)
                  }
                />
                <NumericUnitInput
                  label="Focal Y"
                  ariaLabel={`${editableBp} image focal Y override`}
                  value={snapshot.objectPositionY.value}
                  unit="%"
                  units={['%']}
                  min={0}
                  max={100}
                  step={5}
                  onPreview={(p) =>
                    applyFieldOverride(editableBp, { objectPositionY: p.value }, false)
                  }
                  onChange={(p) =>
                    applyFieldOverride(editableBp, { objectPositionY: p.value }, true)
                  }
                />
              </div>

              {(snapshot.objectFit.isOverriddenHere ||
                snapshot.objectPositionX.isOverriddenHere ||
                snapshot.objectPositionY.isOverriddenHere) && (
                <div class="folio-bp-field-actions">
                  {snapshot.objectFit.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-objectFit-${editableBp}`}
                      onClick={() => resetField(editableBp, 'objectFit')}
                    >
                      ↺ Fit
                    </button>
                  )}
                  {snapshot.objectPositionX.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-objectPositionX-${editableBp}`}
                      onClick={() => resetField(editableBp, 'objectPositionX')}
                    >
                      ↺ X
                    </button>
                  )}
                  {snapshot.objectPositionY.isOverriddenHere && (
                    <button
                      type="button"
                      class="folio-bp-reset-btn"
                      data-testid={`responsive-reset-objectPositionY-${editableBp}`}
                      onClick={() => resetField(editableBp, 'objectPositionY')}
                    >
                      ↺ Y
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
