import type { AutoLayoutConstructionPlan } from '../../engines/layout';

export interface AutoLayoutConstructionPreviewCardProps {
  readonly containerId: string;
  readonly plan: AutoLayoutConstructionPlan | null;
  readonly allowNestedConstruction?: boolean;
  readonly onPreview: (containerId: string, options?: { allowNestedConstruction?: boolean }) => void;
  readonly onCommit: (plan: AutoLayoutConstructionPlan) => void;
  readonly onCancel: () => void;
}

function formatRoleLabel(role: string): string {
  switch (role) {
    case 'background-decoration':
      return 'Backdrop Deco';
    case 'floating-decoration':
      return 'Floating Deco';
    case 'corner-badge':
      return 'Corner Badge';
    case 'explicit-absolute':
      return 'Absolute Pin';
    default:
      return 'In-Flow';
  }
}

export function AutoLayoutConstructionPreviewCard({
  containerId,
  plan,
  allowNestedConstruction = true,
  onPreview,
  onCommit,
  onCancel,
}: AutoLayoutConstructionPreviewCardProps) {
  if (!plan || plan.containerId !== containerId) {
    return (
      <div class="framer-subcontrol" data-testid="autolayout-construct-trigger-row">
        <div class="framer-sublabel-inline">
          <span class="framer-mini-kicker">Auto-Construct</span>
          <button
            type="button"
            class="framer-reflow-btn"
            data-testid="autolayout-preview-btn"
            title="Analyze children, preview hierarchical Auto-Layout, and run visual inspection before committing"
            onClick={() => onPreview(containerId, { allowNestedConstruction })}
          >
            Preview Auto-Layout
          </button>
        </div>
      </div>
    );
  }

  const { visualInspection } = plan;
  const effectiveStatus =
    visualInspection.status ?? (visualInspection.passed ? 'PASS' : 'BLOCKED');
  const isBlocked = effectiveStatus === 'BLOCKED' || !visualInspection.passed;
  const maxDelta = Math.max(
    visualInspection.maxDisplacementPx,
    visualInspection.maxSizeDeltaPx ?? 0,
  );

  const statusLabel = isBlocked
    ? `BLOCKED · Δ ${maxDelta}px`
    : effectiveStatus === 'WARNING'
      ? `WARNING · Δ ${maxDelta}px`
      : maxDelta <= 1
        ? 'ZERO JUMP · PASS'
        : `PASS · Δ ${maxDelta}px`;

  const rootTitle =
    plan.rootMode === 'grid'
      ? `Grid (${plan.gridColumns ?? 2} cols · gap ${plan.columnGap ?? plan.rootGap}px)`
      : plan.rootMode === 'none'
        ? plan.inferredKind === 'overlay'
          ? 'Overlay Composition (Local Freeform)'
          : 'Freeform (Ambiguous — kept safe)'
        : plan.isMultiLevel
          ? `Multi-Level ${plan.rootDirection === 'row' ? 'Row' : 'Column'} (${plan.synthesizedFrames.length} nested group${plan.synthesizedFrames.length === 1 ? '' : 's'})`
          : `${plan.rootDirection === 'row' ? 'Row' : 'Column'} Stack (gap ${plan.rootGap}px)`;

  const messagesToDisplay =
    visualInspection.blockingReasons && visualInspection.blockingReasons.length > 0
      ? visualInspection.blockingReasons
      : visualInspection.warnings;

  return (
    <div
      class="framer-subcontrol"
      data-testid="autolayout-construction-preview-card"
      role="region"
      aria-label="Automatic Layout Construction Preview"
    >
      <div class="framer-sublabel-inline">
        <span class="framer-mini-kicker">Layout Preview &amp; Visual Check</span>
        <span
          class={`inspector-accordion-badge${!isBlocked ? ' is-live' : ''}`}
          data-testid="autolayout-visual-status-badge"
          data-status={effectiveStatus}
        >
          {statusLabel}
        </span>
      </div>

      <div class="framer-seg-row cols-2" role="group" aria-label="Construction hierarchy depth">
        <button
          type="button"
          class={`framer-seg-btn${allowNestedConstruction ? ' is-active' : ''}`}
          aria-pressed={allowNestedConstruction}
          data-testid="autolayout-depth-nested-btn"
          onClick={() => onPreview(containerId, { allowNestedConstruction: true })}
        >
          Multi-Level
        </button>
        <button
          type="button"
          class={`framer-seg-btn${!allowNestedConstruction ? ' is-active' : ''}`}
          aria-pressed={!allowNestedConstruction}
          data-testid="autolayout-depth-flat-btn"
          onClick={() => onPreview(containerId, { allowNestedConstruction: false })}
        >
          Flat 1D
        </button>
      </div>

      <div class="framer-sublabel-inline" data-testid="autolayout-detected-structure">
        <span class="framer-mini-kicker">Structure</span>
        <span class="inspector-sublabel">{rootTitle}</span>
      </div>

      <div class="framer-sublabel-inline" data-testid="autolayout-visual-summary">
        <span class="framer-mini-kicker">Inspection</span>
        <span class="inspector-sublabel">{visualInspection.summaryText}</span>
      </div>

      {plan.groups.length > 0 && (
        <div data-testid="autolayout-groups-list">
          {plan.groups.map((grp) => (
            <div key={grp.id} class="framer-sublabel-inline">
              <span class="framer-mini-kicker">
                {grp.isSynthesizedWrapper ? `+ ${grp.name}` : grp.name}
              </span>
              <span class="inspector-sublabel">
                {grp.mode === 'grid'
                  ? `Grid · gap ${grp.gap}px · ${grp.childIds.length} items`
                  : grp.mode === 'none'
                    ? `${grp.structureKind === 'overlay' ? 'Overlay' : 'Freeform'} · ${grp.childIds.length} items`
                    : `${grp.direction} · gap ${grp.gap}px · align ${grp.alignItems} · ${grp.childIds.length} items`}
              </span>
            </div>
          ))}
        </div>
      )}

      {plan.pinnedOutOfFlow.length > 0 && (
        <div data-testid="autolayout-pinned-list">
          {plan.pinnedOutOfFlow.map((pin) => (
            <div key={pin.nodeId} class="framer-sublabel-inline">
              <span class="framer-mini-kicker">{pin.nodeName}</span>
              <span class="inspector-sublabel">Pinned ({formatRoleLabel(pin.role)})</span>
            </div>
          ))}
        </div>
      )}

      {messagesToDisplay.length > 0 && (
        <div data-testid="autolayout-visual-warnings">
          {messagesToDisplay.map((warning, idx) => (
            <div key={idx} class="inspector-sublabel">
              {warning}
            </div>
          ))}
        </div>
      )}

      <div class="framer-seg-row cols-2" role="group" aria-label="Commit or cancel Auto-Layout construction">
        <button
          type="button"
          class={`framer-seg-btn${isBlocked ? '' : ' is-active'}`}
          data-testid="autolayout-commit-btn"
          disabled={isBlocked}
          aria-disabled={isBlocked}
          title={
            isBlocked
              ? visualInspection.summaryText
              : 'Commit Auto-Layout construction in one atomic Undo step'
          }
          onClick={() => {
            if (!isBlocked) {
              onCommit(plan);
            }
          }}
        >
          Commit Layout
        </button>
        <button
          type="button"
          class="framer-seg-btn"
          data-testid="autolayout-cancel-btn"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
