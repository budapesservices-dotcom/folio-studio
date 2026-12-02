import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type {
  DesignTokenCollection,
  FolioPage,
  FolioProject,
} from '../../core/document/types';
import {
  deleteTemplatePackageRecord,
  listTemplatePackageRecords,
  saveTemplatePackageRecord,
} from '../../core/persistence/indexedDb';
import {
  getAvailableTemplateApplyModes,
  type ResolvedTemplateApplyMode,
  type TemplateApplyMode,
} from '../../core/templates/templateApply';
import {
  createTemplatePackageFromExtraction,
} from '../../core/templates/templateExtraction';
import {
  isTemplateDraftDirty,
  publishTemplateVersion,
  saveTemplateDraft,
  type TemplateKind,
  type TemplatePackageRecord,
} from '../../core/templates/templatePackage';
import { TemplateVisualPreview } from './TemplateVisualPreview';
import {
  TEMPLATE_KIND_LABELS,
  TEMPLATE_KIND_OPTIONS,
  checkKindCompatibilityWithContent,
  createAuthoringFormStateFromRecord,
  createInitialAuthoringFormState,
  extractContentForAuthoringSource,
  filterAdminTemplateRecords,
  formatManifestIndicators,
  formatPublicationLabel,
  getDefaultExtractionSourceConfig,
  getNextOfficialVersionLabel,
  getSuggestedKindForSourceMode,
  getSuggestedTemplateName,
  rememberTemplateAuthorName,
  toTemplateMetadata,
  validateAuthoringFormState,
  type TemplateAuthoringFormState,
  type TemplateAuthoringWorkspaceContext,
  type TemplateExtractionSourceConfig,
  type TemplateExtractionSourceMode,
  type TemplateLibraryPublicationFilter,
  type TemplateStudioTab,
} from './templateAuthoringModel';

export interface TemplateApplyActionResult {
  ok: boolean;
  summary?: string;
  warnings?: string[];
  error?: string;
}

export interface TemplateStudioModalProps {
  open: boolean;
  initialTab: TemplateStudioTab;
  project: FolioProject;
  activePage: FolioPage;
  activeWorkspace: 'main' | 'component';
  editingComponentId: string | null;
  selectedNodeIds: readonly string[];
  designTokens?: DesignTokenCollection;
  onApplyTemplate?: (
    record: TemplatePackageRecord,
    mode: TemplateApplyMode,
  ) => TemplateApplyActionResult;
  onNotice: (message: string) => void;
  onClose: () => void;
}

function formatDateTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function TemplateStudioModal({
  open,
  initialTab,
  project,
  activePage,
  activeWorkspace,
  editingComponentId,
  selectedNodeIds,
  designTokens,
  onApplyTemplate,
  onNotice,
  onClose,
}: TemplateStudioModalProps) {
  const workspaceContext = useMemo<TemplateAuthoringWorkspaceContext>(
    () => ({
      activePageId: activePage.id,
      activeWorkspace,
      editingComponentId,
      selectedNodeIds,
    }),
    [activePage.id, activeWorkspace, editingComponentId, selectedNodeIds],
  );

  const [activeTab, setActiveTab] = useState<TemplateStudioTab>(initialTab);
  const [records, setRecords] = useState<TemplatePackageRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Authoring state (new or same-ID edit)
  const [editingRecord, setEditingRecord] = useState<TemplatePackageRecord | null>(null);
  const [reextractContent, setReextractContent] = useState(false);
  const [sourceConfig, setSourceConfig] = useState<TemplateExtractionSourceConfig>(() =>
    getDefaultExtractionSourceConfig(project, workspaceContext),
  );
  const [formState, setFormState] = useState<TemplateAuthoringFormState>(() =>
    createInitialAuthoringFormState(
      project,
      workspaceContext,
      getDefaultExtractionSourceConfig(project, workspaceContext),
    ),
  );
  const [nameTouched, setNameTouched] = useState(false);
  const [kindTouched, setKindTouched] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<keyof TemplateAuthoringFormState, string>>
  >({});

  // Library state
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [publicationFilter, setPublicationFilter] =
    useState<TemplateLibraryPublicationFilter>('all');
  const [kindFilter, setKindFilter] = useState<'all' | TemplateKind>('all');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [selectedApplyMode, setSelectedApplyMode] = useState<ResolvedTemplateApplyMode | null>(null);

  const refreshRecords = useCallback(async (preferredSelectId?: string | null) => {
    setLoading(true);
    try {
      const loaded = await listTemplatePackageRecords({ ownerType: 'admin' });
      setRecords(loaded);
      setSelectedRecordId((current) => {
        if (preferredSelectId && loaded.some((item) => item.id === preferredSelectId)) {
          return preferredSelectId;
        }
        if (current && loaded.some((item) => item.id === current)) {
          return current;
        }
        return loaded[0]?.id ?? null;
      });
    } catch (error) {
      setErrorBanner(
        error instanceof Error ? error.message : 'Unable to load saved templates from browser storage.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const resetAuthoringForNew = useCallback(() => {
    const nextSource = getDefaultExtractionSourceConfig(project, workspaceContext);
    setEditingRecord(null);
    setReextractContent(false);
    setSourceConfig(nextSource);
    setFormState(createInitialAuthoringFormState(project, workspaceContext, nextSource));
    setNameTouched(false);
    setKindTouched(false);
    setFieldErrors({});
    setErrorBanner(null);
  }, [project, workspaceContext]);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setStatusMessage(null);
    setPendingDeleteId(null);
    resetAuthoringForNew();
    void refreshRecords();
  }, [open, initialTab, resetAuthoringForNew, refreshRecords]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const extractionPreview = useMemo(() => {
    if (!open) return null;
    if (editingRecord && !reextractContent) {
      return {
        ok: true as const,
        result: {
          suggestedKind: editingRecord.draft.metadata.kind,
          content: editingRecord.draft.content,
          manifest: editingRecord.draft.manifest,
        },
      };
    }
    return extractContentForAuthoringSource(project, workspaceContext, sourceConfig);
  }, [open, editingRecord, reextractContent, project, workspaceContext, sourceConfig]);

  const kindCompatibilityError = useMemo(() => {
    if (!extractionPreview || !extractionPreview.ok) return null;
    return checkKindCompatibilityWithContent(formState.kind, extractionPreview.result.content);
  }, [extractionPreview, formState.kind]);

  const previewIndicators = useMemo(() => {
    if (!extractionPreview || !extractionPreview.ok) return null;
    return formatManifestIndicators(extractionPreview.result.manifest, formState.kind);
  }, [extractionPreview, formState.kind]);

  const filteredRecords = useMemo(
    () =>
      filterAdminTemplateRecords(records, {
        searchQuery,
        publicationFilter,
        kindFilter,
      }),
    [records, searchQuery, publicationFilter, kindFilter],
  );

  const selectedRecord = useMemo(() => {
    if (filteredRecords.length === 0) return null;
    return (
      filteredRecords.find((record) => record.id === selectedRecordId) ??
      filteredRecords[0] ??
      null
    );
  }, [filteredRecords, selectedRecordId]);

  const availableApplyModes = useMemo(() => {
    if (!selectedRecord) return [];
    return getAvailableTemplateApplyModes(
      selectedRecord.draft.content,
      selectedRecord.draft.metadata.kind,
      selectedNodeIds.length > 0,
    );
  }, [selectedRecord, selectedNodeIds.length]);

  useEffect(() => {
    if (!selectedRecord) {
      setSelectedApplyMode(null);
      return;
    }
    const defaultMode =
      availableApplyModes.find((option) => option.recommended)?.mode ??
      availableApplyModes[0]?.mode ??
      null;
    setSelectedApplyMode((current) => {
      if (current && availableApplyModes.some((option) => option.mode === current)) {
        return current;
      }
      return defaultMode;
    });
  }, [selectedRecord?.id, availableApplyModes]);

  const selectedTargetNodeName = useMemo(() => {
    if (selectedNodeIds.length === 0) return null;
    const node = activePage.document.nodes.find((item) => item.id === selectedNodeIds[0]);
    return node?.name ?? null;
  }, [activePage.document.nodes, selectedNodeIds]);

  const privateCount = useMemo(
    () => records.filter((item) => item.publication === 'private').length,
    [records],
  );
  const officialCount = useMemo(
    () => records.filter((item) => item.publication === 'official').length,
    [records],
  );

  if (!open) return null;

  const updateSourceConfig = (updater: (current: TemplateExtractionSourceConfig) => TemplateExtractionSourceConfig) => {
    setSourceConfig((current) => {
      const next = updater(current);
      if (!editingRecord) {
        setFormState((prevForm) => ({
          ...prevForm,
          ...(nameTouched ? {} : { name: getSuggestedTemplateName(project, workspaceContext, next) }),
          ...(kindTouched ? {} : { kind: getSuggestedKindForSourceMode(next.mode) }),
        }));
      }
      return next;
    });
    setErrorBanner(null);
  };

  const handleSwitchSourceMode = (mode: TemplateExtractionSourceMode) => {
    updateSourceConfig((current) => ({ ...current, mode }));
  };

  const handleToggleBundleId = (field: 'pageIds' | 'componentIds', id: string) => {
    updateSourceConfig((current) => {
      const existing = current.bundle[field];
      const nextList = existing.includes(id)
        ? existing.filter((item) => item !== id)
        : [...existing, id];
      return {
        ...current,
        bundle: {
          ...current.bundle,
          [field]: nextList,
        },
      };
    });
  };

  const handleBeginEditRecord = (record: TemplatePackageRecord) => {
    setEditingRecord(record);
    setReextractContent(false);
    setSourceConfig(getDefaultExtractionSourceConfig(project, workspaceContext));
    setFormState(createAuthoringFormStateFromRecord(record));
    setNameTouched(true);
    setKindTouched(true);
    setFieldErrors({});
    setErrorBanner(null);
    setStatusMessage(null);
    setActiveTab('author');
  };

  const handleSaveTemplate = async (event: Event) => {
    event.preventDefault();
    setErrorBanner(null);
    setStatusMessage(null);

    const validation = validateAuthoringFormState(formState);
    setFieldErrors(validation.fieldErrors);
    if (!validation.valid) {
      setErrorBanner(validation.summary ?? 'Please review the highlighted metadata fields.');
      return;
    }

    if (!extractionPreview || !extractionPreview.ok) {
      setErrorBanner(
        extractionPreview && !extractionPreview.ok
          ? extractionPreview.error
          : 'Unable to extract native FOLIO content.',
      );
      return;
    }

    const compatibilityError = checkKindCompatibilityWithContent(
      formState.kind,
      extractionPreview.result.content,
    );
    if (compatibilityError) {
      setFieldErrors((prev) => ({ ...prev, kind: compatibilityError }));
      setErrorBanner(compatibilityError);
      return;
    }

    setBusyAction('save');
    try {
      const metadata = toTemplateMetadata(formState);
      rememberTemplateAuthorName(metadata.author);

      let savedRecord: TemplatePackageRecord;
      if (editingRecord) {
        savedRecord = saveTemplateDraft(
          editingRecord,
          metadata,
          extractionPreview.result.content,
        );
      } else {
        savedRecord = createTemplatePackageFromExtraction(extractionPreview.result, {
          ownerType: 'admin',
          metadata,
        });
      }

      await saveTemplatePackageRecord(savedRecord);
      await refreshRecords(savedRecord.id);

      const message = editingRecord
        ? `Saved changes to "${savedRecord.draft.metadata.name}" (ID ${savedRecord.id}, Draft rev ${savedRecord.draft.revision}).`
        : `Saved "${savedRecord.draft.metadata.name}" to Private Admin Template Library.`;

      resetAuthoringForNew();
      setStatusMessage(message);
      setActiveTab('library');
      onNotice(message);
    } catch (error) {
      setErrorBanner(
        error instanceof Error ? error.message : 'Unable to save the template package.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublishOfficial = async (record: TemplatePackageRecord) => {
    setBusyAction(`publish:${record.id}`);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const published = publishTemplateVersion(record, 'official');
      await saveTemplatePackageRecord(published);
      await refreshRecords(published.id);
      const message = `Published "${published.draft.metadata.name}" to Official Collection as v${published.currentVersion}.`;
      setStatusMessage(message);
      onNotice(message);
    } catch (error) {
      setErrorBanner(
        error instanceof Error ? error.message : 'Unable to publish template to Official Collection.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteDraft = async (record: TemplatePackageRecord) => {
    setBusyAction(`delete:${record.id}`);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      await deleteTemplatePackageRecord(record.id);
      setPendingDeleteId(null);
      if (editingRecord?.id === record.id) {
        resetAuthoringForNew();
      }
      await refreshRecords(null);
      const message = `Deleted private draft "${record.draft.metadata.name}".`;
      setStatusMessage(message);
      onNotice(message);
    } catch (error) {
      setErrorBanner(
        error instanceof Error ? error.message : 'Unable to delete template draft.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplySelectedTemplate = (record: TemplatePackageRecord) => {
    if (!onApplyTemplate) return;
    setErrorBanner(null);
    setStatusMessage(null);
    const modeToUse: TemplateApplyMode =
      selectedApplyMode ?? availableApplyModes[0]?.mode ?? 'auto';
    const result = onApplyTemplate(record, modeToUse);
    if (!result.ok) {
      setErrorBanner(result.error ?? 'Unable to apply template to workspace.');
      return;
    }
    onClose();
  };

  const selectedIndicators = selectedRecord
    ? formatManifestIndicators(selectedRecord.draft.manifest, selectedRecord.draft.metadata.kind)
    : null;
  const selectedIsDirty = selectedRecord ? isTemplateDraftDirty(selectedRecord) : false;
  const nextOfficialVersion = selectedRecord
    ? getNextOfficialVersionLabel(selectedRecord.currentVersion)
    : '1.0.0';
  const activeApplyOption =
    availableApplyModes.find((option) => option.mode === selectedApplyMode) ??
    availableApplyModes[0] ??
    null;

  return (
    <div
      class="template-studio-backdrop"
      role="presentation"
      data-testid="template-studio-modal"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        class="template-studio-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-studio-modal-title"
      >
        <header class="template-studio-header">
          <div class="template-studio-title-group">
            <h3 id="template-studio-modal-title">FOLIO Template Studio</h3>
            <span class="template-studio-subtitle">
              Native editable template packages · Private Admin Library · Direct Official publishing
            </span>
          </div>

          <div class="template-studio-header-right">
            <div class="template-studio-tabs" role="tablist" aria-label="Template Studio sections">
              <button
                type="button"
                role="tab"
                data-testid="template-studio-tab-author"
                aria-selected={activeTab === 'author'}
                class={`template-studio-tab ${activeTab === 'author' ? 'active' : ''}`}
                onClick={() => {
                  setErrorBanner(null);
                  setActiveTab('author');
                }}
              >
                {editingRecord ? 'Edit Template' : 'Save as Template'}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="template-studio-tab-library"
                aria-selected={activeTab === 'library'}
                class={`template-studio-tab ${activeTab === 'library' ? 'active' : ''}`}
                onClick={() => {
                  setErrorBanner(null);
                  setActiveTab('library');
                }}
              >
                Admin Library ({records.length})
              </button>
            </div>

            <button
              type="button"
              class="template-studio-close"
              aria-label="Close Template Studio"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>

        <div class="template-studio-body">
          {errorBanner && (
            <div class="template-studio-banner is-error" role="alert" data-testid="template-studio-error">
              <span>{errorBanner}</span>
              <button
                type="button"
                class="template-studio-dismiss"
                aria-label="Dismiss error"
                onClick={() => setErrorBanner(null)}
              >
                ×
              </button>
            </div>
          )}

          {statusMessage && (
            <div class="template-studio-banner is-success" role="status" data-testid="template-studio-status">
              <span>{statusMessage}</span>
              <button
                type="button"
                class="template-studio-dismiss"
                aria-label="Dismiss status message"
                onClick={() => setStatusMessage(null)}
              >
                ×
              </button>
            </div>
          )}

          {activeTab === 'author' ? (
            <form class="template-author-form" onSubmit={handleSaveTemplate} noValidate>
              {editingRecord && (
                <div class="template-edit-context" data-testid="template-edit-context">
                  <div class="template-edit-context-copy">
                    <strong>Editing Existing Template (Same Permanent ID)</strong>
                    <span class="template-mono">
                      ID {editingRecord.id} · Draft rev {editingRecord.draft.revision} ·{' '}
                      {formatPublicationLabel(editingRecord.publication)}
                      {editingRecord.currentVersion ? ` v${editingRecord.currentVersion}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="template-studio-secondary-btn"
                    onClick={() => {
                      resetAuthoringForNew();
                      setActiveTab('library');
                    }}
                  >
                    Cancel Edit
                  </button>
                </div>
              )}

              <div class="template-author-grid">
                {/* Left Column: Author Metadata */}
                <div class="template-author-col">
                  <div class="template-section-heading">
                    <h4>Template Metadata</h4>
                    <span>Stored directly in the Universal Template Package V1 draft.</span>
                  </div>

                  <div class="template-field">
                    <label htmlFor="template-meta-name">Template Name</label>
                    <input
                      id="template-meta-name"
                      type="text"
                      class={`template-input ${fieldErrors.name ? 'has-error' : ''}`}
                      data-testid="template-name-input"
                      maxLength={120}
                      placeholder="e.g. Interactive Pricing Hero"
                      value={formState.name}
                      onInput={(event) => {
                        setNameTouched(true);
                        const value = event.currentTarget.value;
                        setFormState((prev) => ({ ...prev, name: value }));
                        setFieldErrors((prev) => ({ ...prev, name: undefined }));
                      }}
                    />
                    {fieldErrors.name && <span class="template-field-error">{fieldErrors.name}</span>}
                  </div>

                  <div class="template-field">
                    <label htmlFor="template-meta-author">Author</label>
                    <input
                      id="template-meta-author"
                      type="text"
                      class={`template-input ${fieldErrors.author ? 'has-error' : ''}`}
                      data-testid="template-author-input"
                      maxLength={80}
                      placeholder="Public author display name"
                      value={formState.author}
                      onInput={(event) => {
                        const value = event.currentTarget.value;
                        setFormState((prev) => ({ ...prev, author: value }));
                        setFieldErrors((prev) => ({ ...prev, author: undefined }));
                      }}
                    />
                    {fieldErrors.author && (
                      <span class="template-field-error">{fieldErrors.author}</span>
                    )}
                  </div>

                  <div class="template-field-row">
                    <div class="template-field">
                      <label htmlFor="template-meta-release-date">Release Date</label>
                      <input
                        id="template-meta-release-date"
                        type="date"
                        class={`template-input template-mono ${fieldErrors.releaseDate ? 'has-error' : ''}`}
                        data-testid="template-release-date-input"
                        value={formState.releaseDate}
                        onInput={(event) => {
                          const value = event.currentTarget.value;
                          setFormState((prev) => ({ ...prev, releaseDate: value }));
                          setFieldErrors((prev) => ({ ...prev, releaseDate: undefined }));
                        }}
                      />
                      {fieldErrors.releaseDate && (
                        <span class="template-field-error">{fieldErrors.releaseDate}</span>
                      )}
                    </div>

                    <div class="template-field">
                      <label htmlFor="template-meta-kind">Primary Category</label>
                      <select
                        id="template-meta-kind"
                        class={`template-select ${fieldErrors.kind || kindCompatibilityError ? 'has-error' : ''}`}
                        data-testid="template-kind-select"
                        value={formState.kind}
                        onChange={(event) => {
                          setKindTouched(true);
                          const value = event.currentTarget.value as TemplateKind;
                          setFormState((prev) => ({ ...prev, kind: value }));
                          setFieldErrors((prev) => ({ ...prev, kind: undefined }));
                        }}
                      >
                        {TEMPLATE_KIND_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      {(fieldErrors.kind || kindCompatibilityError) && (
                        <span class="template-field-error">
                          {fieldErrors.kind ?? kindCompatibilityError}
                        </span>
                      )}
                    </div>
                  </div>

                  <div class="template-field">
                    <div class="template-field-label-row">
                      <label htmlFor="template-meta-description">Description (Optional)</label>
                      <span class="template-char-count template-mono">
                        {formState.description.length} / 600
                      </span>
                    </div>
                    <textarea
                      id="template-meta-description"
                      class={`template-textarea ${fieldErrors.description ? 'has-error' : ''}`}
                      data-testid="template-description-input"
                      rows={3}
                      maxLength={600}
                      placeholder="Summarize what this native template contains and how designers or developers can customize it."
                      value={formState.description}
                      onInput={(event) => {
                        const value = event.currentTarget.value;
                        setFormState((prev) => ({ ...prev, description: value }));
                        setFieldErrors((prev) => ({ ...prev, description: undefined }));
                      }}
                    />
                    {fieldErrors.description && (
                      <span class="template-field-error">{fieldErrors.description}</span>
                    )}
                  </div>
                </div>

                {/* Right Column: Native Source Extraction & Derived Manifest */}
                <div class="template-author-col template-author-col-right">
                  <div class="template-section-heading">
                    <h4>Native Content Source</h4>
                    <span>Extracts safe deep-cloned FOLIO data without mutating your project.</span>
                  </div>

                  {editingRecord && (
                    <label class="template-checkbox-row">
                      <input
                        type="checkbox"
                        data-testid="template-reextract-checkbox"
                        checked={reextractContent}
                        onChange={(event) => setReextractContent(event.currentTarget.checked)}
                      />
                      <span>Re-extract native content from current workspace</span>
                    </label>
                  )}

                  {(!editingRecord || reextractContent) && (
                    <div class="template-source-picker">
                      <div class="template-source-modes" role="group" aria-label="Extraction source">
                        {(
                          [
                            { id: 'page', label: 'Page' },
                            { id: 'component', label: 'Component' },
                            { id: 'selection', label: 'Canvas Selection' },
                            { id: 'animation', label: 'Animation / Rig' },
                            { id: 'bundle', label: 'Bundle' },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            data-testid={`template-source-mode-${item.id}`}
                            aria-pressed={sourceConfig.mode === item.id}
                            class={`template-source-mode-btn ${sourceConfig.mode === item.id ? 'active' : ''}`}
                            onClick={() => handleSwitchSourceMode(item.id)}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      {sourceConfig.mode === 'page' && (
                        <div class="template-field">
                          <label htmlFor="template-source-page">Source Page</label>
                          <select
                            id="template-source-page"
                            class="template-select"
                            data-testid="template-source-page-select"
                            value={sourceConfig.pageId}
                            onChange={(event) =>
                              updateSourceConfig((current) => ({
                                ...current,
                                pageId: event.currentTarget.value,
                              }))
                            }
                          >
                            {project.pages.map((page) => (
                              <option key={page.id} value={page.id}>
                                {page.name} ({page.document.nodes.length} layers)
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {sourceConfig.mode === 'component' && (
                        <div class="template-field">
                          <label htmlFor="template-source-component">Component Master</label>
                          {project.components.length === 0 ? (
                            <p class="template-helper-note">
                              No Component Masters exist in this project yet. Save a component in Component Rack first.
                            </p>
                          ) : (
                            <select
                              id="template-source-component"
                              class="template-select"
                              data-testid="template-source-component-select"
                              value={sourceConfig.componentId}
                              onChange={(event) =>
                                updateSourceConfig((current) => ({
                                  ...current,
                                  componentId: event.currentTarget.value,
                                }))
                              }
                            >
                              {project.components.map((component) => (
                                <option key={component.id} value={component.id}>
                                  {component.name} ({component.document.nodes.length} layers)
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      )}

                      {sourceConfig.mode === 'selection' && (
                        <p class="template-helper-note" data-testid="template-selection-summary">
                          {selectedNodeIds.length > 0
                            ? `${selectedNodeIds.length} selected ${selectedNodeIds.length === 1 ? 'layer' : 'layers'} on ${
                                activeWorkspace === 'component' ? 'Component Canvas' : `Page "${activePage.name}"`
                              }. Child nodes, clipping masks, related components, animations, rigs, and logic are included automatically.`
                            : 'No layers are currently selected on the active canvas. Select layers first, or choose Page / Component / Bundle.'}
                        </p>
                      )}

                      {sourceConfig.mode === 'animation' && (
                        <div class="template-field-row">
                          <div class="template-field">
                            <label htmlFor="template-anim-scope">Motion Scope</label>
                            <select
                              id="template-anim-scope"
                              class="template-select"
                              value={sourceConfig.animationScope}
                              onChange={(event) =>
                                updateSourceConfig((current) => ({
                                  ...current,
                                  animationScope: event.currentTarget.value as 'page' | 'component',
                                }))
                              }
                            >
                              <option value="page">Page Motion</option>
                              <option value="component" disabled={project.components.length === 0}>
                                Component Motion
                              </option>
                            </select>
                          </div>

                          <div class="template-field">
                            <label htmlFor="template-anim-target">
                              {sourceConfig.animationScope === 'component' ? 'Component' : 'Page'}
                            </label>
                            {sourceConfig.animationScope === 'component' ? (
                              <select
                                id="template-anim-target"
                                class="template-select"
                                value={sourceConfig.componentId}
                                onChange={(event) =>
                                  updateSourceConfig((current) => ({
                                    ...current,
                                    componentId: event.currentTarget.value,
                                  }))
                                }
                              >
                                {project.components.map((component) => (
                                  <option key={component.id} value={component.id}>
                                    {component.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <select
                                id="template-anim-target"
                                class="template-select"
                                value={sourceConfig.pageId}
                                onChange={(event) =>
                                  updateSourceConfig((current) => ({
                                    ...current,
                                    pageId: event.currentTarget.value,
                                  }))
                                }
                              >
                                {project.pages.map((page) => (
                                  <option key={page.id} value={page.id}>
                                    {page.name}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>
                      )}

                      {sourceConfig.mode === 'bundle' && (
                        <div class="template-bundle-options">
                          <div class="template-bundle-group">
                            <span class="template-bundle-group-title">Pages</span>
                            <div class="template-bundle-checks">
                              {project.pages.map((page) => (
                                <label key={page.id} class="template-checkbox-row">
                                  <input
                                    type="checkbox"
                                    checked={sourceConfig.bundle.pageIds.includes(page.id)}
                                    onChange={() => handleToggleBundleId('pageIds', page.id)}
                                  />
                                  <span>{page.name}</span>
                                </label>
                              ))}
                            </div>
                          </div>

                          {project.components.length > 0 && (
                            <div class="template-bundle-group">
                              <span class="template-bundle-group-title">Components</span>
                              <div class="template-bundle-checks">
                                {project.components.map((component) => (
                                  <label key={component.id} class="template-checkbox-row">
                                    <input
                                      type="checkbox"
                                      checked={sourceConfig.bundle.componentIds.includes(component.id)}
                                      onChange={() => handleToggleBundleId('componentIds', component.id)}
                                    />
                                    <span>{component.name}</span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          )}

                          <div class="template-bundle-group">
                            <span class="template-bundle-group-title">Additional Systems</span>
                            <div class="template-bundle-checks">
                              {selectedNodeIds.length > 0 && (
                                <label class="template-checkbox-row">
                                  <input
                                    type="checkbox"
                                    checked={sourceConfig.bundle.includeCurrentSelection}
                                    onChange={(event) => {
                                      const checked = event.currentTarget.checked;
                                      updateSourceConfig((current) => ({
                                        ...current,
                                        bundle: {
                                          ...current.bundle,
                                          includeCurrentSelection: checked,
                                        },
                                      }));
                                    }}
                                  />
                                  <span>Current Canvas Selection ({selectedNodeIds.length})</span>
                                </label>
                              )}
                              <label class="template-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={sourceConfig.bundle.includePageAnimations}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    updateSourceConfig((current) => ({
                                      ...current,
                                      bundle: {
                                        ...current.bundle,
                                        includePageAnimations: checked,
                                      },
                                    }));
                                  }}
                                />
                                <span>Animations</span>
                              </label>
                              <label class="template-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={sourceConfig.bundle.includePageStateMachines}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    updateSourceConfig((current) => ({
                                      ...current,
                                      bundle: {
                                        ...current.bundle,
                                        includePageStateMachines: checked,
                                      },
                                    }));
                                  }}
                                />
                                <span>State Machines</span>
                              </label>
                              <label class="template-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={sourceConfig.bundle.includePageRigs}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    updateSourceConfig((current) => ({
                                      ...current,
                                      bundle: {
                                        ...current.bundle,
                                        includePageRigs: checked,
                                      },
                                    }));
                                  }}
                                />
                                <span>Rigs</span>
                              </label>
                              <label class="template-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={sourceConfig.bundle.includePageLogicGraphs}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    updateSourceConfig((current) => ({
                                      ...current,
                                      bundle: {
                                        ...current.bundle,
                                        includePageLogicGraphs: checked,
                                      },
                                    }));
                                  }}
                                />
                                <span>Node Logic Graphs</span>
                              </label>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Native Visual Preview of Extracted Content */}
                  {extractionPreview && extractionPreview.ok && (
                    <TemplateVisualPreview
                      content={extractionPreview.result.content}
                      kind={formState.kind}
                      projectComponents={project.components}
                      projectAssets={project.assets}
                      designTokens={designTokens}
                      variant="author"
                      testId="template-author-visual-preview"
                    />
                  )}

                  {/* Derived Manifest Preview */}
                  <div class="template-manifest-panel" data-testid="template-manifest-preview">
                    <div class="template-manifest-header">
                      <strong>Derived Content Manifest</strong>
                      <span>Primary: {TEMPLATE_KIND_LABELS[formState.kind]}</span>
                    </div>

                    {extractionPreview && extractionPreview.ok ? (
                      <>
                        <p class="template-manifest-line template-mono">
                          {previewIndicators && previewIndicators.all.length > 0
                            ? previewIndicators.all.join(' · ')
                            : 'Empty content'}
                        </p>
                        {previewIndicators && previewIndicators.secondary.length > 0 && (
                          <p class="template-manifest-secondary">
                            Included capabilities: {previewIndicators.secondary.join(' · ')} (primary
                            category stays {TEMPLATE_KIND_LABELS[formState.kind]}).
                          </p>
                        )}
                      </>
                    ) : (
                      <p class="template-manifest-error" role="status">
                        {extractionPreview && !extractionPreview.ok
                          ? extractionPreview.error
                          : 'Select a valid native source to compute the manifest.'}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <footer class="template-author-footer">
                <span class="template-footer-note">
                  {editingRecord
                    ? 'Saving increments the draft revision under this exact template ID without replacing published versions.'
                    : 'Saved as a private Admin draft in IndexedDB. Publish to Official anytime from Admin Library.'}
                </span>
                <div class="template-footer-actions">
                  <button
                    type="button"
                    class="template-studio-secondary-btn"
                    onClick={() => {
                      if (editingRecord) {
                        resetAuthoringForNew();
                        setActiveTab('library');
                      } else {
                        onClose();
                      }
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="template-studio-primary-btn"
                    data-testid="template-save-btn"
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'save'
                      ? 'Saving…'
                      : editingRecord
                        ? 'Save Changes (Same ID)'
                        : 'Save to Private Library'}
                  </button>
                </div>
              </footer>
            </form>
          ) : (
            <div class="template-library-view">
              <div class="template-library-toolbar">
                <input
                  type="search"
                  class="template-input template-library-search-input"
                  data-testid="template-library-search"
                  aria-label="Search Admin Template Library"
                  placeholder="Search by template name, author, ID, or date…"
                  value={searchQuery}
                  onInput={(event) => setSearchQuery(event.currentTarget.value)}
                />

                <div
                  class="template-publication-filters"
                  role="group"
                  aria-label="Filter by publication status"
                >
                  {(
                    [
                      { id: 'all', label: `All (${records.length})` },
                      { id: 'private', label: `Private (${privateCount})` },
                      { id: 'official', label: `Official (${officialCount})` },
                    ] as const
                  ).map((filterItem) => (
                    <button
                      key={filterItem.id}
                      type="button"
                      data-testid={`template-filter-${filterItem.id}`}
                      aria-pressed={publicationFilter === filterItem.id}
                      class={`template-filter-btn ${publicationFilter === filterItem.id ? 'active' : ''}`}
                      onClick={() => setPublicationFilter(filterItem.id)}
                    >
                      {filterItem.label}
                    </button>
                  ))}
                </div>

                <select
                  class="template-select template-kind-filter-select"
                  aria-label="Filter by primary category"
                  data-testid="template-filter-kind"
                  value={kindFilter}
                  onChange={(event) =>
                    setKindFilter(event.currentTarget.value as 'all' | TemplateKind)
                  }
                >
                  <option value="all">All Categories</option>
                  {TEMPLATE_KIND_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  class="template-studio-primary-btn"
                  data-testid="template-library-new-btn"
                  onClick={() => {
                    resetAuthoringForNew();
                    setActiveTab('author');
                  }}
                >
                  + Save New
                </button>
              </div>

              {loading && records.length === 0 ? (
                <div class="template-library-empty-state">Loading Admin Template Library…</div>
              ) : records.length === 0 ? (
                <div class="template-library-empty-state" data-testid="admin-template-empty">
                  <strong>No saved templates in your Private Admin Library yet.</strong>
                  <span>
                    Extract a Page, Component, Canvas Selection, Animation/Rig, or Bundle to build
                    reusable native FOLIO templates.
                  </span>
                  <button
                    type="button"
                    class="template-studio-primary-btn"
                    onClick={() => {
                      resetAuthoringForNew();
                      setActiveTab('author');
                    }}
                  >
                    Save Current Work as Template
                  </button>
                </div>
              ) : filteredRecords.length === 0 ? (
                <div class="template-library-empty-state">
                  <strong>No templates match the active filters.</strong>
                  <button
                    type="button"
                    class="template-studio-secondary-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setPublicationFilter('all');
                      setKindFilter('all');
                    }}
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                <div class="template-library-split">
                  {/* Left: Template List */}
                  <div
                    class="template-library-list"
                    role="list"
                    aria-label="Saved Admin templates"
                    data-testid="admin-template-list"
                  >
                    {filteredRecords.map((record) => {
                      const isSelected = selectedRecord?.id === record.id;
                      const dirty = isTemplateDraftDirty(record);
                      const indicators = formatManifestIndicators(
                        record.draft.manifest,
                        record.draft.metadata.kind,
                      );
                      return (
                        <button
                          key={record.id}
                          type="button"
                          role="listitem"
                          aria-current={isSelected ? 'true' : undefined}
                          data-testid={`admin-template-row-${record.id}`}
                          class={`template-list-row ${isSelected ? 'is-selected' : ''}`}
                          onClick={() => {
                            setSelectedRecordId(record.id);
                            setPendingDeleteId(null);
                          }}
                        >
                          <span class="template-list-row-title">{record.draft.metadata.name}</span>
                          <span class="template-list-row-meta template-mono">
                            {TEMPLATE_KIND_LABELS[record.draft.metadata.kind]} ·{' '}
                            {formatPublicationLabel(record.publication)}
                            {record.currentVersion ? ` v${record.currentVersion}` : ''} · rev{' '}
                            {record.draft.revision}
                            {record.currentVersion && dirty ? ' · Unpublished edits' : ''}
                          </span>
                          <span class="template-list-row-sub">
                            {record.draft.metadata.author} · {record.draft.metadata.releaseDate}
                            {indicators.all.length > 0 ? ` · ${indicators.all.slice(0, 3).join(' · ')}` : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Right: Detail & Version History */}
                  {selectedRecord && (
                    <div class="template-detail-pane" data-testid="admin-template-detail">
                      <div class="template-detail-header">
                        <div class="template-detail-heading">
                          <h4 data-testid="template-detail-name">
                            {selectedRecord.draft.metadata.name}
                          </h4>
                          <span class="template-detail-meta template-mono" data-testid="template-detail-status">
                            {TEMPLATE_KIND_LABELS[selectedRecord.draft.metadata.kind]} ·{' '}
                            {formatPublicationLabel(selectedRecord.publication)}
                            {selectedRecord.currentVersion ? ` v${selectedRecord.currentVersion}` : ''} ·
                            Draft rev {selectedRecord.draft.revision}
                            {selectedRecord.currentVersion && selectedIsDirty
                              ? ' · Unpublished edits'
                              : ''}
                          </span>
                        </div>
                      </div>

                      <TemplateVisualPreview
                        content={selectedRecord.draft.content}
                        kind={selectedRecord.draft.metadata.kind}
                        projectComponents={project.components}
                        projectAssets={project.assets}
                        designTokens={designTokens}
                        variant="detail"
                        testId="template-detail-visual-preview"
                      />

                      {onApplyTemplate && availableApplyModes.length > 0 && (
                        <div class="template-apply-panel" data-testid="template-apply-panel">
                          <div class="template-apply-controls">
                            <div class="template-apply-mode-field">
                              <label htmlFor="template-apply-mode">Apply Mode</label>
                              {availableApplyModes.length > 1 ? (
                                <select
                                  id="template-apply-mode"
                                  class="template-select"
                                  data-testid="template-apply-mode-select"
                                  value={activeApplyOption?.mode ?? ''}
                                  onChange={(event) =>
                                    setSelectedApplyMode(
                                      event.currentTarget.value as ResolvedTemplateApplyMode,
                                    )
                                  }
                                >
                                  {availableApplyModes.map((option) => (
                                    <option key={option.mode} value={option.mode}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span
                                  class="template-apply-single-mode"
                                  data-testid="template-apply-mode-label"
                                >
                                  {activeApplyOption?.label}
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              class="template-studio-apply-btn"
                              data-testid="template-apply-btn"
                              disabled={busyAction !== null}
                              onClick={() => handleApplySelectedTemplate(selectedRecord)}
                            >
                              {activeApplyOption?.label ?? 'Apply to Workspace'}
                            </button>
                          </div>

                          <p class="template-apply-hint">
                            {activeApplyOption?.description}
                            {activeApplyOption?.mode === 'animation' && (
                              <>
                                {' '}
                                {selectedTargetNodeName
                                  ? `Target layer: "${selectedTargetNodeName}" on "${activePage.name}".`
                                  : `Target page: "${activePage.name}" (select a canvas layer to retarget tracks to it).`}
                              </>
                            )}
                            {' '}
                            Runs as a single Undo/Redo native transaction with collision-free IDs.
                          </p>
                        </div>
                      )}

                      <dl class="template-detail-facts">
                        <div>
                          <dt>Permanent ID</dt>
                          <dd class="template-mono" data-testid="template-detail-id">
                            {selectedRecord.id}
                          </dd>
                        </div>
                        <div>
                          <dt>Author</dt>
                          <dd>{selectedRecord.draft.metadata.author}</dd>
                        </div>
                        <div>
                          <dt>Release Date</dt>
                          <dd class="template-mono">{selectedRecord.draft.metadata.releaseDate}</dd>
                        </div>
                        <div>
                          <dt>Last Updated</dt>
                          <dd class="template-mono">
                            {formatDateTime(selectedRecord.draft.updatedAt)}
                          </dd>
                        </div>
                      </dl>

                      {selectedRecord.draft.metadata.description && (
                        <p class="template-detail-description">
                          {selectedRecord.draft.metadata.description}
                        </p>
                      )}

                      <div class="template-detail-section">
                        <h5>Derived Content Manifest</h5>
                        <p class="template-manifest-line template-mono" data-testid="template-detail-manifest">
                          {selectedIndicators && selectedIndicators.all.length > 0
                            ? selectedIndicators.all.join(' · ')
                            : 'Empty'}
                        </p>
                        {selectedIndicators && selectedIndicators.secondary.length > 0 && (
                          <p class="template-manifest-secondary">
                            Secondary indicators: {selectedIndicators.secondary.join(' · ')}
                          </p>
                        )}
                      </div>

                      <div class="template-detail-actions">
                        <button
                          type="button"
                          class="template-studio-secondary-btn"
                          data-testid="template-edit-same-id-btn"
                          disabled={busyAction !== null}
                          onClick={() => handleBeginEditRecord(selectedRecord)}
                        >
                          Edit Draft (Same ID)
                        </button>

                        <button
                          type="button"
                          class="template-studio-primary-btn"
                          data-testid="template-publish-official-btn"
                          disabled={busyAction !== null || !selectedIsDirty}
                          onClick={() => {
                            void handlePublishOfficial(selectedRecord);
                          }}
                        >
                          {busyAction === `publish:${selectedRecord.id}`
                            ? 'Publishing…'
                            : !selectedIsDirty
                              ? `Official v${selectedRecord.currentVersion} Up to Date`
                              : selectedRecord.currentVersion
                                ? `Publish Official Update (v${nextOfficialVersion})`
                                : `Publish Official (v${nextOfficialVersion})`}
                        </button>

                        {selectedRecord.publication === 'private' ? (
                          pendingDeleteId === selectedRecord.id ? (
                            <>
                              <button
                                type="button"
                                class="template-studio-danger-btn"
                                data-testid="template-confirm-delete-btn"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleDeleteDraft(selectedRecord);
                                }}
                              >
                                {busyAction === `delete:${selectedRecord.id}`
                                  ? 'Deleting…'
                                  : 'Confirm Delete'}
                              </button>
                              <button
                                type="button"
                                class="template-studio-secondary-btn"
                                disabled={busyAction !== null}
                                onClick={() => setPendingDeleteId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              class="template-studio-secondary-btn"
                              data-testid="template-delete-draft-btn"
                              disabled={busyAction !== null}
                              onClick={() => setPendingDeleteId(selectedRecord.id)}
                            >
                              Delete Draft
                            </button>
                          )
                        ) : (
                          <span class="template-delete-guard-note" data-testid="template-delete-guard-note">
                            Published Official templates cannot be hard-deleted to preserve version history.
                          </span>
                        )}
                      </div>

                      <div class="template-detail-section" data-testid="template-version-history">
                        <h5>
                          Version History ({selectedRecord.versions.length})
                        </h5>
                        {selectedRecord.versions.length === 0 ? (
                          <p class="template-helper-note">
                            Not published yet. Publish to Official Collection to record immutable snapshot v1.0.0.
                          </p>
                        ) : (
                          <ol class="template-version-list">
                            {[...selectedRecord.versions].reverse().map((version) => {
                              const versionIndicators = formatManifestIndicators(
                                version.manifest,
                                version.metadata.kind,
                              );
                              return (
                                <li
                                  key={version.version}
                                  class="template-version-item"
                                  data-testid={`template-version-${version.version}`}
                                >
                                  <div class="template-version-item-top">
                                    <strong class="template-mono">v{version.version}</strong>
                                    <span class="template-mono">
                                      Official · Draft rev {version.revision} ·{' '}
                                      {formatDateTime(version.publishedAt)}
                                    </span>
                                  </div>
                                  <div class="template-version-item-copy">
                                    <span>
                                      {version.metadata.name} · {TEMPLATE_KIND_LABELS[version.metadata.kind]} ·{' '}
                                      {version.metadata.author} · {version.metadata.releaseDate}
                                    </span>
                                    <span class="template-mono">
                                      {versionIndicators.all.join(' · ')}
                                    </span>
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
