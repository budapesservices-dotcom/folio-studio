import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignTokenCollection,
} from '../core/document/types';
import {
  splitHighlightSegments,
  tokenizeTemplateSearch,
} from '../core/document/templates';
import { listTemplatePackageRecords } from '../core/persistence/indexedDb';
import type { TemplateApplyMode } from '../core/templates/templateApply';
import type { TemplateKind, TemplatePackageRecord } from '../core/templates/templatePackage';
import type { EditorTarget } from './editorContext';
import type { TemplateApplyActionResult } from './workspace/TemplateStudioModal';
import { TemplateVisualPreview } from './workspace/TemplateVisualPreview';
import {
  TEMPLATE_KIND_LABELS,
  TEMPLATE_KIND_OPTIONS,
  filterAdminTemplateRecords,
  formatManifestIndicators,
  formatPublicationLabel,
} from './workspace/templateAuthoringModel';

type FilterTab = 'all' | TemplateKind;

const FILTER_TABS: ReadonlyArray<{ id: FilterTab; label: string; ariaLabel: string }> = [
  { id: 'all', label: 'All', ariaLabel: 'All saved templates' },
  ...TEMPLATE_KIND_OPTIONS.map((option) => ({
    id: option.value,
    label: option.value === 'component' ? 'Comp' : option.value === 'animation' ? 'Motion' : option.label,
    ariaLabel: `${option.label} templates`,
  })),
];

export interface TemplateLibraryPopoverProps {
  workspace: EditorTarget;
  projectComponents?: readonly ComponentDefinition[];
  projectAssets?: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  onApplyTemplate?: (
    record: TemplatePackageRecord,
    mode: TemplateApplyMode,
  ) => TemplateApplyActionResult;
  onOpenCreateTemplate?: () => void;
  onOpenManageTemplates?: () => void;
  onHoverHint: (title: string, description: string, shortcuts?: string[]) => void;
  onClose: () => void;
}

export function TemplateLibraryPopover({
  workspace,
  projectComponents = [],
  projectAssets = [],
  designTokens,
  onApplyTemplate,
  onOpenCreateTemplate,
  onOpenManageTemplates,
  onHoverHint,
  onClose,
}: TemplateLibraryPopoverProps) {
  const isVectorStudio = workspace === 'component';
  const [records, setRecords] = useState<TemplatePackageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeKind, setActiveKind] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await listTemplatePackageRecords();
      setRecords(loaded);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to load saved templates from storage.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  useEffect(() => {
    if (loading || records.length === 0) return;
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [loading, records.length]);

  const searchTokens = useMemo(() => tokenizeTemplateSearch(searchQuery), [searchQuery]);
  const hasSearchQuery = searchTokens.length > 0;

  const kindCounts = useMemo(() => {
    const matchingAll = filterAdminTemplateRecords(records, {
      searchQuery,
      publicationFilter: 'all',
      kindFilter: 'all',
    });
    const counts: Record<FilterTab, number> = {
      all: matchingAll.length,
      page: 0,
      component: 0,
      node: 0,
      animation: 0,
      bundle: 0,
    };
    for (const record of matchingAll) {
      counts[record.draft.metadata.kind] += 1;
    }
    return counts;
  }, [records, searchQuery]);

  const filteredRecords = useMemo(
    () =>
      filterAdminTemplateRecords(records, {
        searchQuery,
        publicationFilter: 'all',
        kindFilter: activeKind,
      }),
    [records, searchQuery, activeKind],
  );

  const handleApplyRecord = useCallback(
    (record: TemplatePackageRecord) => {
      if (!onApplyTemplate) return;
      setErrorMessage(null);
      const result = onApplyTemplate(record, 'auto');
      if (result.ok) {
        onClose();
      } else {
        setErrorMessage(result.error ?? 'Unable to apply template.');
      }
    },
    [onApplyTemplate, onClose],
  );

  const handleOpenCreate = useCallback(() => {
    onClose();
    onOpenCreateTemplate?.();
  }, [onClose, onOpenCreateTemplate]);

  const handleOpenManage = useCallback(() => {
    onClose();
    onOpenManageTemplates?.();
  }, [onClose, onOpenManageTemplates]);

  return (
    <div
      class={'tool-rack-menu template-library-popover' + (isVectorStudio ? ' is-vector-studio' : '')}
      role="dialog"
      aria-label="Template library"
      data-testid="template-library-popover"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (searchQuery.trim().length > 0) {
            setSearchQuery('');
            searchInputRef.current?.focus();
            return;
          }
          onClose();
        }
      }}
    >
      <div class="template-library-header">
        <div class="template-library-heading">
          <strong class="template-library-title">My Templates</strong>
          <span class="template-library-count" aria-live="polite" aria-atomic="true">
            {loading
              ? 'Loading…'
              : records.length === 0
                ? '0 saved'
                : `${filteredRecords.length} of ${records.length}`}
          </span>
        </div>
        <div class="template-library-header-actions">
          {onOpenCreateTemplate && (
            <button
              type="button"
              class="template-library-action-btn is-primary"
              data-testid="template-popover-new-btn"
              title="Save current page, component, selection, or animation as a new reusable template"
              onClick={handleOpenCreate}
              onMouseEnter={() => onHoverHint(
                'SAVE AS TEMPLATE',
                'Open Template Studio to package your own Page, Component, Nodes, Animation, or Bundle.',
              )}
            >
              + New
            </button>
          )}
          {onOpenManageTemplates && (
            <button
              type="button"
              class="template-library-action-btn"
              data-testid="template-popover-studio-btn"
              title="Open Template Studio to edit, organize, publish, or delete your templates"
              onClick={handleOpenManage}
              onMouseEnter={() => onHoverHint(
                'TEMPLATE STUDIO',
                'Manage your saved native templates, inspect previews, edit versions, or delete entries.',
              )}
            >
              Manage
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div class="template-library-error" role="alert" data-testid="template-library-error">
          {errorMessage}
        </div>
      )}

      {records.length > 0 && (
        <div class="template-library-controls">
          <div class="template-library-search-wrap">
            <svg
              class="template-library-search-icon"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={searchInputRef}
              type="search"
              class="template-library-search"
              placeholder="Search your templates..."
              aria-label="Search templates"
              autoComplete="off"
              spellcheck={false}
              value={searchQuery}
              onInput={(event) => setSearchQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && filteredRecords.length > 0) {
                  event.preventDefault();
                  event.stopPropagation();
                  handleApplyRecord(filteredRecords[0]);
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                class="template-library-search-clear"
                aria-label="Clear template search"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>

          <div class="template-category-tabs is-six-cols" role="tablist" aria-label="Template kinds">
            {FILTER_TABS.map((tab) => {
              const count = kindCounts[tab.id];
              const isActive = activeKind === tab.id;
              const isDimmed = count === 0 && !isActive;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`${tab.ariaLabel} (${count})`}
                  class={
                    'template-category-tab'
                    + (isActive ? ' active' : '')
                    + (isDimmed ? ' is-empty' : '')
                  }
                  onClick={() => setActiveKind(tab.id)}
                >
                  <span class="template-category-tab-label">{tab.label}</span>
                  <span class="template-category-tab-count" aria-hidden="true">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {loading ? (
        <div class="template-library-empty" role="status" aria-live="polite">
          <p>Loading your saved templates…</p>
        </div>
      ) : records.length === 0 ? (
        <div
          class="template-library-empty"
          role="status"
          aria-live="polite"
          data-testid="template-library-empty-state"
        >
          <p class="template-library-empty-title">No custom templates yet</p>
          <p class="template-library-empty-subtitle">
            Save any page, component, selection, or animation from your workspace to build your own template library.
          </p>
          <div class="template-library-empty-actions">
            {onOpenCreateTemplate && (
              <button
                type="button"
                class="template-library-reset-btn is-primary"
                data-testid="template-popover-create-btn"
                onClick={handleOpenCreate}
              >
                + Save as Template
              </button>
            )}
            {onOpenManageTemplates && (
              <button
                type="button"
                class="template-library-reset-btn"
                data-testid="template-popover-manage-btn"
                onClick={handleOpenManage}
              >
                Open Template Studio
              </button>
            )}
          </div>
        </div>
      ) : filteredRecords.length === 0 ? (
        <div class="template-library-empty" role="status" aria-live="polite">
          {activeKind !== 'all' && kindCounts.all > 0 ? (
            <>
              <p>
                No {TEMPLATE_KIND_LABELS[activeKind]} templates match
                {hasSearchQuery ? ` “${searchQuery.trim()}”` : ' this filter'}.
              </p>
              <div class="template-library-empty-actions">
                <button
                  type="button"
                  class="template-library-reset-btn is-primary"
                  onClick={() => {
                    setActiveKind('all');
                    searchInputRef.current?.focus();
                  }}
                >
                  Show {kindCounts.all} {kindCounts.all === 1 ? 'match' : 'matches'} in All
                </button>
                {hasSearchQuery && (
                  <button
                    type="button"
                    class="template-library-reset-btn"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                  >
                    Clear search
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <p>No saved templates match “{searchQuery.trim()}”.</p>
              <div class="template-library-empty-actions">
                <button
                  type="button"
                  class="template-library-reset-btn"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveKind('all');
                    searchInputRef.current?.focus();
                  }}
                >
                  Clear search
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div class="template-library-sections" aria-label="Saved templates">
          <div class="template-library-grid" role="list" aria-label="Saved custom templates">
            {filteredRecords.map((record) => {
              const { metadata, manifest, content } = record.draft;
              const titleSegments = splitHighlightSegments(metadata.name, searchTokens);
              const kindLabel = TEMPLATE_KIND_LABELS[metadata.kind];
              const indicators = formatManifestIndicators(manifest, metadata.kind);
              const metaSummary = indicators.all.slice(0, 2).join(' · ') || kindLabel;
              const statusLabel = formatPublicationLabel(record.publication);

              return (
                <div
                  class="template-card"
                  role="listitem"
                  key={record.id}
                  data-template-id={record.id}
                  data-template-kind={metadata.kind}
                  data-testid={`custom-template-card-${record.id}`}
                >
                  <button
                    type="button"
                    class="template-card-primary"
                    title={`Apply ${metadata.name} (${kindLabel})`}
                    onClick={() => handleApplyRecord(record)}
                    onMouseEnter={() => onHoverHint(
                      metadata.name.toUpperCase(),
                      metadata.description?.trim()
                        ? `${metadata.description.trim()} Click to apply to workspace.`
                        : `Click to apply this ${kindLabel.toLowerCase()} template to your active workspace.`,
                      [kindLabel.toUpperCase(), statusLabel.toUpperCase()],
                    )}
                  >
                    <span class="template-card-preview is-dark" aria-hidden="true">
                      <TemplateVisualPreview
                        content={content}
                        kind={metadata.kind}
                        projectComponents={projectComponents}
                        projectAssets={projectAssets}
                        designTokens={designTokens}
                        variant="card"
                        testId={`custom-template-preview-${record.id}`}
                      />
                    </span>
                    <span class="template-card-body">
                      <span class="template-card-name">
                        {titleSegments.map((segment, index) => (
                          segment.match ? (
                            <mark key={index} class="template-search-match">{segment.text}</mark>
                          ) : (
                            <span key={index}>{segment.text}</span>
                          )
                        ))}
                      </span>
                      <span class="template-card-meta">
                        {kindLabel} · {metaSummary}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
