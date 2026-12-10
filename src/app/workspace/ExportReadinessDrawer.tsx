import { useState } from 'preact/hooks';
import type {
  A11yQuickFix,
  ExportReadinessReport,
  ReadinessCategory,
} from '../../engines/codegen';

type SeverityFilter = 'all' | 'blocker' | 'warning' | 'info';
type CategoryFilter = 'all' | ReadinessCategory;

export interface ExportReadinessDrawerProps {
  report: ExportReadinessReport;
  onClose: () => void;
  onFocusNode: (nodeId: string, pageId?: string) => void;
  onApplyA11yFix?: (fix: A11yQuickFix, pageId?: string) => void;
  onApplyAllA11yFixes?: () => void;
  onExportZip?: () => void;
}

const SEVERITY_LABEL = {
  blocker: 'Blocker',
  warning: 'Warning',
  info: 'Note',
  pass: 'Pass',
} as const;

const CATEGORY_SHORT_LABEL: Record<ReadinessCategory, string> = {
  accessibility: 'Accessibility',
  naming: 'Layer Naming',
  assets: 'Assets & Fonts',
  runtime: 'Runtime',
  tokens: 'Tokens',
};

export function ExportReadinessDrawer({
  report,
  onClose,
  onFocusNode,
  onApplyA11yFix,
  onApplyAllA11yFixes,
  onExportZip,
}: ExportReadinessDrawerProps) {
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');

  const filteredItems = report.items.filter((item) => {
    if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
    return true;
  });

  const statusText =
    report.status === 'ready'
      ? 'Ready to hand off'
      : report.status === 'warnings'
        ? 'Ready with warnings'
        : 'Needs attention';

  return (
    <section
      class="export-readiness-drawer"
      aria-label="Export Readiness Inspector"
      data-testid="export-readiness-drawer"
    >
      <div class="readiness-header">
        <div class="readiness-title-group">
          <strong class="readiness-title">Export Readiness</strong>
          <span class={`readiness-status-text is-${report.status}`}>{statusText}</span>
          <span class="readiness-meta-line" aria-label="Readiness summary metrics">
            <span>{report.pageCount} {report.pageCount === 1 ? 'page' : 'pages'}</span>
            <span aria-hidden="true">·</span>
            <span>{report.blockerCount} blockers</span>
            <span aria-hidden="true">·</span>
            <span>{report.warningCount} warnings</span>
            <span aria-hidden="true">·</span>
            <span>{report.passedCount} passed</span>
            <span aria-hidden="true">·</span>
            <span>{report.tokenCoveragePercent}% token coverage</span>
          </span>
        </div>

        <div class="readiness-header-actions">
          {onApplyAllA11yFixes && report.fixableA11yCount > 0 && (
            <button
              type="button"
              class="code-text-action code-text-action-primary"
              onClick={onApplyAllA11yFixes}
            >
              Fix All A11y ({report.fixableA11yCount})
            </button>
          )}
          {onExportZip && (
            <button
              type="button"
              class="code-text-action"
              onClick={onExportZip}
            >
              Export ZIP
            </button>
          )}
          <button
            type="button"
            class="code-text-action"
            onClick={onClose}
            aria-label="Close Export Readiness Inspector"
          >
            Hide
          </button>
        </div>
      </div>

      <div class="readiness-controls-bar">
        <div class="code-segmented" role="group" aria-label="Filter readiness by severity">
          {([
            { id: 'all', label: `All (${report.items.length})` },
            { id: 'blocker', label: `Blockers (${report.blockerCount})` },
            { id: 'warning', label: `Warnings (${report.warningCount})` },
            { id: 'info', label: `Notes (${report.infoCount})` },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              class={`code-segment-btn${severityFilter === tab.id ? ' is-active' : ''}`}
              aria-pressed={severityFilter === tab.id}
              onClick={() => setSeverityFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div class="readiness-category-tabs" role="group" aria-label="Filter readiness by category">
          <button
            type="button"
            class={`readiness-cat-btn${categoryFilter === 'all' ? ' is-active' : ''}`}
            aria-pressed={categoryFilter === 'all'}
            onClick={() => setCategoryFilter('all')}
          >
            All Areas
          </button>
          {report.categories.map((cat) => {
            const count = cat.blockerCount + cat.warningCount + cat.infoCount;
            return (
              <button
                key={cat.category}
                type="button"
                class={`readiness-cat-btn${categoryFilter === cat.category ? ' is-active' : ''}`}
                aria-pressed={categoryFilter === cat.category}
                onClick={() => setCategoryFilter(cat.category)}
              >
                <span>{cat.label}</span>
                <span class="readiness-cat-count">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {report.items.length === 0 ? (
        <p class="readiness-empty is-pass" role="status">
          All accessibility, layer naming, asset, runtime, and token checks passed across {report.pageCount}{' '}
          {report.pageCount === 1 ? 'page' : 'pages'}. Ready to hand off.
        </p>
      ) : filteredItems.length === 0 ? (
        <p class="readiness-empty" role="status">
          No readiness findings match the selected filter.
        </p>
      ) : (
        <ul class="readiness-list" aria-label="Export readiness findings">
          {filteredItems.map((item) => (
            <li key={item.id} class={`readiness-row is-${item.severity}`}>
              <span class={`readiness-severity is-${item.severity}`}>
                {SEVERITY_LABEL[item.severity]}
              </span>
              <div class="readiness-row-copy">
                <div class="readiness-row-head">
                  <span class="readiness-row-title">{item.title}</span>
                  <span class="readiness-row-context">
                    {item.pageName ? `${item.pageName} · ` : ''}
                    {CATEGORY_SHORT_LABEL[item.category]}
                  </span>
                </div>
                <div class="readiness-row-msg">{item.message}</div>
                {item.detail && <div class="readiness-row-detail">{item.detail}</div>}
              </div>
              <div class="readiness-row-actions">
                {item.a11yFix && onApplyA11yFix && (
                  <button
                    type="button"
                    class="code-text-action code-text-action-primary"
                    onClick={() => onApplyA11yFix(item.a11yFix!, item.pageId)}
                  >
                    {item.a11yFix.label}
                  </button>
                )}
                {item.nodeId && (
                  <button
                    type="button"
                    class="code-text-action"
                    onClick={() => onFocusNode(item.nodeId!, item.pageId)}
                  >
                    Focus
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
