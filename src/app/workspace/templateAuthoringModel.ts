import type { FolioProject } from '../../core/document/types';
import {
  TEMPLATE_KINDS,
  type TemplateKind,
  type TemplatePackageContent,
  type TemplatePackageManifest,
  type TemplatePackageMetadata,
  type TemplatePackageRecord,
  type TemplatePublication,
} from '../../core/templates/templatePackage';
import {
  extractAnimationTemplateContent,
  extractBundleTemplateContent,
  extractComponentTemplateContent,
  extractNodeSelectionTemplateContent,
  extractPageTemplateContent,
  type TemplateExtractionResult,
} from '../../core/templates/templateExtraction';

export type TemplateStudioTab = 'author' | 'library';

export type TemplateExtractionSourceMode =
  | 'page'
  | 'component'
  | 'selection'
  | 'animation'
  | 'bundle';

export type TemplateLibraryPublicationFilter = 'all' | 'private' | 'official';

export interface TemplateAuthoringWorkspaceContext {
  readonly activePageId: string;
  readonly activeWorkspace: 'main' | 'component';
  readonly editingComponentId: string | null;
  readonly selectedNodeIds: readonly string[];
}

export interface TemplateBundleSourceSelection {
  readonly pageIds: readonly string[];
  readonly componentIds: readonly string[];
  readonly includeCurrentSelection: boolean;
  readonly includePageAnimations: boolean;
  readonly includePageStateMachines: boolean;
  readonly includePageRigs: boolean;
  readonly includePageLogicGraphs: boolean;
}

export interface TemplateExtractionSourceConfig {
  readonly mode: TemplateExtractionSourceMode;
  readonly pageId: string;
  readonly componentId: string;
  readonly animationScope: 'page' | 'component';
  readonly bundle: TemplateBundleSourceSelection;
}

export interface TemplateAuthoringFormState {
  readonly name: string;
  readonly author: string;
  readonly releaseDate: string;
  readonly kind: TemplateKind;
  readonly description: string;
}

export interface TemplateAuthoringValidationResult {
  readonly valid: boolean;
  readonly fieldErrors: Partial<Record<keyof TemplateAuthoringFormState, string>>;
  readonly summary: string | null;
}

export interface TemplateKindOption {
  readonly value: TemplateKind;
  readonly label: string;
  readonly description: string;
}

export const TEMPLATE_KIND_OPTIONS: readonly TemplateKindOption[] = [
  {
    value: 'page',
    label: 'Page',
    description: 'Full editable page layout with its components, motion, logic, and assets.',
  },
  {
    value: 'component',
    label: 'Component',
    description: 'Reusable Component Master with optional embedded animations, rigs, and logic.',
  },
  {
    value: 'node',
    label: 'Node',
    description: 'Selected canvas nodes, groups, clipping masks, or Node Logic graphs.',
  },
  {
    value: 'animation',
    label: 'Animation',
    description: 'Animation clips, State Machines, and Rig definitions.',
  },
  {
    value: 'bundle',
    label: 'Bundle',
    description: 'Deliberate combination of multiple native FOLIO asset types.',
  },
] as const;

export const TEMPLATE_KIND_LABELS: Readonly<Record<TemplateKind, string>> = {
  page: 'Page',
  component: 'Component',
  node: 'Node',
  animation: 'Animation',
  bundle: 'Bundle',
};

const AUTHOR_STORAGE_KEY = 'folio.template-author-name.v1';

export function formatLocalDateInputValue(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isValidReleaseDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function getSavedTemplateAuthorName(): string {
  try {
    const stored = globalThis.localStorage?.getItem(AUTHOR_STORAGE_KEY)?.trim();
    if (stored && stored.length > 0 && stored.length <= 80) return stored;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'FOLIO Studio Team';
}

export function rememberTemplateAuthorName(author: string): void {
  const trimmed = author.trim();
  if (!trimmed || trimmed.length > 80) return;
  try {
    globalThis.localStorage?.setItem(AUTHOR_STORAGE_KEY, trimmed);
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function getDefaultExtractionSourceConfig(
  project: FolioProject,
  context: TemplateAuthoringWorkspaceContext,
): TemplateExtractionSourceConfig {
  const activePage =
    project.pages.find((page) => page.id === context.activePageId) ?? project.pages[0];
  const fallbackPageId = activePage?.id ?? project.activePageId;
  const preferredComponentId =
    (context.editingComponentId &&
      project.components.some((component) => component.id === context.editingComponentId)
      ? context.editingComponentId
      : project.components[0]?.id) ?? '';

  let mode: TemplateExtractionSourceMode = 'page';
  if (context.activeWorkspace === 'component' && preferredComponentId) {
    mode = 'component';
  } else if (context.selectedNodeIds.length > 0) {
    mode = 'selection';
  }

  return {
    mode,
    pageId: fallbackPageId,
    componentId: preferredComponentId,
    animationScope:
      context.activeWorkspace === 'component' && preferredComponentId ? 'component' : 'page',
    bundle: {
      pageIds: fallbackPageId ? [fallbackPageId] : [],
      componentIds: preferredComponentId ? [preferredComponentId] : [],
      includeCurrentSelection: false,
      includePageAnimations: true,
      includePageStateMachines: true,
      includePageRigs: true,
      includePageLogicGraphs: true,
    },
  };
}

export function getSuggestedKindForSourceMode(mode: TemplateExtractionSourceMode): TemplateKind {
  switch (mode) {
    case 'page':
      return 'page';
    case 'component':
      return 'component';
    case 'selection':
      return 'node';
    case 'animation':
      return 'animation';
    case 'bundle':
      return 'bundle';
  }
}

export function getSuggestedTemplateName(
  project: FolioProject,
  context: TemplateAuthoringWorkspaceContext,
  source: TemplateExtractionSourceConfig,
): string {
  if (source.mode === 'component') {
    const component = project.components.find((item) => item.id === source.componentId);
    if (component?.name.trim()) return component.name.trim();
    return 'Component Template';
  }
  if (source.mode === 'selection') {
    const count = context.selectedNodeIds.length;
    if (count === 1) {
      const targetDoc =
        context.activeWorkspace === 'component' && context.editingComponentId
          ? project.components.find((c) => c.id === context.editingComponentId)?.document
          : project.pages.find((p) => p.id === context.activePageId)?.document;
      const node = targetDoc?.nodes.find((item) => item.id === context.selectedNodeIds[0]);
      if (node?.name.trim()) return node.name.trim();
    }
    return count > 1 ? `Selection Group (${count} layers)` : 'Node Template';
  }
  if (source.mode === 'animation') {
    if (source.animationScope === 'component') {
      const component = project.components.find((item) => item.id === source.componentId);
      return component?.name.trim() ? `${component.name.trim()} Motion` : 'Component Motion';
    }
    const page = project.pages.find((item) => item.id === source.pageId);
    return page?.name.trim() ? `${page.name.trim()} Motion` : 'Animation Template';
  }
  if (source.mode === 'bundle') {
    return `${project.metadata.name.trim() || 'FOLIO'} Bundle`;
  }
  const page = project.pages.find((item) => item.id === source.pageId);
  if (page?.name.trim()) return page.name.trim();
  return `${project.metadata.name.trim() || 'FOLIO'} Page`;
}

export function createInitialAuthoringFormState(
  project: FolioProject,
  context: TemplateAuthoringWorkspaceContext,
  source: TemplateExtractionSourceConfig,
  now: Date = new Date(),
): TemplateAuthoringFormState {
  return {
    name: getSuggestedTemplateName(project, context, source),
    author: getSavedTemplateAuthorName(),
    releaseDate: formatLocalDateInputValue(now),
    kind: getSuggestedKindForSourceMode(source.mode),
    description: '',
  };
}

export function createAuthoringFormStateFromRecord(
  record: TemplatePackageRecord,
): TemplateAuthoringFormState {
  return {
    name: record.draft.metadata.name,
    author: record.draft.metadata.author,
    releaseDate: record.draft.metadata.releaseDate,
    kind: record.draft.metadata.kind,
    description: record.draft.metadata.description ?? '',
  };
}

export function validateAuthoringFormState(
  form: TemplateAuthoringFormState,
): TemplateAuthoringValidationResult {
  const fieldErrors: Partial<Record<keyof TemplateAuthoringFormState, string>> = {};
  const trimmedName = form.name.trim();
  const trimmedAuthor = form.author.trim();

  if (trimmedName.length === 0) {
    fieldErrors.name = 'Template name is required.';
  } else if (trimmedName.length > 120) {
    fieldErrors.name = 'Template name must be 120 characters or fewer.';
  }

  if (trimmedAuthor.length === 0) {
    fieldErrors.author = 'Author name is required.';
  } else if (trimmedAuthor.length > 80) {
    fieldErrors.author = 'Author name must be 80 characters or fewer.';
  }

  if (!isValidReleaseDateString(form.releaseDate)) {
    fieldErrors.releaseDate = 'Choose a valid release date (YYYY-MM-DD).';
  }

  if (!(TEMPLATE_KINDS as readonly string[]).includes(form.kind)) {
    fieldErrors.kind = 'Choose a supported primary template category.';
  }

  if (form.description.length > 600) {
    fieldErrors.description = 'Description must be 600 characters or fewer.';
  }

  const firstError = Object.values(fieldErrors)[0] ?? null;
  return {
    valid: firstError === null,
    fieldErrors,
    summary: firstError,
  };
}

export function toTemplateMetadata(form: TemplateAuthoringFormState): TemplatePackageMetadata {
  const trimmedDescription = form.description.trim();
  return {
    name: form.name.trim(),
    author: form.author.trim(),
    releaseDate: form.releaseDate,
    kind: form.kind,
    ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
  };
}

export type SourceExtractionOutcome =
  | { readonly ok: true; readonly result: TemplateExtractionResult }
  | { readonly ok: false; readonly error: string };

export function extractContentForAuthoringSource(
  project: FolioProject,
  context: TemplateAuthoringWorkspaceContext,
  source: TemplateExtractionSourceConfig,
): SourceExtractionOutcome {
  try {
    if (source.mode === 'page') {
      const result = extractPageTemplateContent(project, {
        pageId: source.pageId || context.activePageId,
      });
      return { ok: true, result };
    }

    if (source.mode === 'component') {
      if (!source.componentId) {
        return {
          ok: false,
          error: 'No Component Master is available in this project. Create a component in Component Rack first.',
        };
      }
      const result = extractComponentTemplateContent(project, {
        componentId: source.componentId,
      });
      return { ok: true, result };
    }

    if (source.mode === 'selection') {
      if (context.selectedNodeIds.length === 0) {
        return {
          ok: false,
          error: 'Select one or more layers on the active canvas before extracting a Node template.',
        };
      }
      const result = extractNodeSelectionTemplateContent(project, {
        nodeIds: context.selectedNodeIds,
        ...(context.activeWorkspace === 'component' && context.editingComponentId
          ? { componentId: context.editingComponentId }
          : { pageId: context.activePageId }),
      });
      return { ok: true, result };
    }

    if (source.mode === 'animation') {
      if (source.animationScope === 'component') {
        const component = project.components.find((item) => item.id === source.componentId);
        if (!component) {
          return {
            ok: false,
            error: 'Select a valid Component Master to extract component animations, state machines, or rigs.',
          };
        }
        const animationIds = (component.animations ?? []).map((item) => item.id);
        const stateMachineIds = (component.stateMachines ?? []).map((item) => item.id);
        const rigIds = (component.document.rigs ?? []).map((item) => item.id);
        if (animationIds.length + stateMachineIds.length + rigIds.length === 0) {
          return {
            ok: false,
            error: `Component "${component.name}" has no animations, state machines, or rigs yet.`,
          };
        }
        const result = extractAnimationTemplateContent(project, {
          source: { scope: 'component', componentId: component.id },
          animationIds,
          stateMachineIds,
          rigIds,
        });
        return { ok: true, result };
      }

      const pageId = source.pageId || context.activePageId;
      const page = project.pages.find((item) => item.id === pageId);
      if (!page) {
        return { ok: false, error: 'Select a valid page to extract animation data.' };
      }
      const animationIds = (project.animations ?? [])
        .filter((clip) => !clip.pageId || clip.pageId === page.id)
        .map((clip) => clip.id);
      const stateMachineIds = (project.stateMachines ?? [])
        .filter((sm) => !sm.pageId || sm.pageId === page.id)
        .map((sm) => sm.id);
      const rigIds = (page.document.rigs ?? []).map((rig) => rig.id);
      if (animationIds.length + stateMachineIds.length + rigIds.length === 0) {
        return {
          ok: false,
          error: `Page "${page.name}" has no animations, state machines, or rigs yet.`,
        };
      }
      const result = extractAnimationTemplateContent(project, {
        source: { scope: 'page', pageId: page.id },
        animationIds,
        stateMachineIds,
        rigIds,
      });
      return { ok: true, result };
    }

    // Bundle mode
    const activePage =
      project.pages.find((item) => item.id === context.activePageId) ?? project.pages[0];
    const pageIdSet = new Set(source.bundle.pageIds);
    const animationIds = source.bundle.includePageAnimations
      ? (project.animations ?? [])
          .filter((clip) => !clip.pageId || pageIdSet.has(clip.pageId) || clip.pageId === activePage?.id)
          .map((clip) => clip.id)
      : [];
    const stateMachineIds = source.bundle.includePageStateMachines
      ? (project.stateMachines ?? [])
          .filter((sm) => !sm.pageId || pageIdSet.has(sm.pageId) || sm.pageId === activePage?.id)
          .map((sm) => sm.id)
      : [];
    const rigIds = source.bundle.includePageRigs
      ? project.pages
          .filter((page) => pageIdSet.has(page.id) || page.id === activePage?.id)
          .flatMap((page) => (page.document.rigs ?? []).map((rig) => rig.id))
      : [];
    const logicGraphIds = source.bundle.includePageLogicGraphs
      ? (project.logicGraphs ?? [])
          .filter((graph) => {
            if (graph.scope === 'project') return true;
            if (graph.scope === 'page') {
              return !graph.targetId || pageIdSet.has(graph.targetId) || graph.targetId === activePage?.id;
            }
            if (graph.scope === 'component') {
              return Boolean(graph.targetId && source.bundle.componentIds.includes(graph.targetId));
            }
            return false;
          })
          .map((graph) => graph.id)
      : [];
    const nodeSelections =
      source.bundle.includeCurrentSelection && context.selectedNodeIds.length > 0
        ? [
            {
              nodeIds: context.selectedNodeIds,
              ...(context.activeWorkspace === 'component' && context.editingComponentId
                ? { componentId: context.editingComponentId }
                : { pageId: context.activePageId }),
            },
          ]
        : [];

    const result = extractBundleTemplateContent(project, {
      pageIds: source.bundle.pageIds,
      componentIds: source.bundle.componentIds,
      nodeSelections,
      animationIds,
      stateMachineIds,
      rigIds,
      logicGraphIds,
    });
    return { ok: true, result };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Unable to extract native FOLIO content.',
    };
  }
}

export function checkKindCompatibilityWithContent(
  kind: TemplateKind,
  content: TemplatePackageContent,
): string | null {
  if (kind === 'page' && (content.pages?.length ?? 0) === 0) {
    return 'Primary category "Page" requires at least one extracted Page. Switch source to Page/Bundle or choose another category.';
  }
  if (kind === 'component' && (content.components?.length ?? 0) === 0) {
    return 'Primary category "Component" requires at least one extracted Component. Select a Component source or choose another category.';
  }
  if (kind === 'node' && (content.nodes?.length ?? 0) + (content.logicGraphs?.length ?? 0) === 0) {
    return 'Primary category "Node" requires extracted Canvas nodes or Node Logic graphs.';
  }
  if (
    kind === 'animation' &&
    (content.animations?.length ?? 0) +
      (content.stateMachines?.length ?? 0) +
      (content.rigs?.length ?? 0) === 0
  ) {
    return 'Primary category "Animation" requires at least one animation clip, state machine, or rig.';
  }
  return null;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export interface ManifestIndicatorSummary {
  /** All non-zero manifest counts in canonical reading order. */
  readonly all: readonly string[];
  /** Non-zero secondary indicators that complement the primary category without changing it. */
  readonly secondary: readonly string[];
}

export function formatManifestIndicators(
  manifest: TemplatePackageManifest,
  primaryKind?: TemplateKind,
): ManifestIndicatorSummary {
  const entries: Array<{ readonly key: string; readonly label: string }> = [];

  if (manifest.pageCount > 0) {
    entries.push({ key: 'page', label: pluralize(manifest.pageCount, 'page') });
  }
  if (manifest.componentCount > 0) {
    entries.push({ key: 'component', label: pluralize(manifest.componentCount, 'component') });
  }
  if (manifest.nodeCount > 0) {
    entries.push({ key: 'node', label: pluralize(manifest.nodeCount, 'node') });
  }
  if (manifest.animationCount > 0) {
    entries.push({ key: 'animation', label: pluralize(manifest.animationCount, 'animation') });
  }
  if (manifest.stateMachineCount > 0) {
    entries.push({
      key: 'stateMachine',
      label: pluralize(manifest.stateMachineCount, 'state machine'),
    });
  }
  if (manifest.rigCount > 0) {
    entries.push({ key: 'rig', label: pluralize(manifest.rigCount, 'rig') });
  }
  if (manifest.logicGraphCount > 0) {
    entries.push({
      key: 'logic',
      label: `${pluralize(manifest.logicGraphCount, 'logic graph')} (${manifest.logicNodeCount} ${
        manifest.logicNodeCount === 1 ? 'node' : 'nodes'
      })`,
    });
  }
  if (manifest.assetCount > 0) {
    entries.push({ key: 'asset', label: pluralize(manifest.assetCount, 'asset') });
  }

  const primaryKeySet = new Set<string>();
  if (primaryKind === 'page') primaryKeySet.add('page');
  if (primaryKind === 'component') primaryKeySet.add('component');
  if (primaryKind === 'node') primaryKeySet.add('node');
  if (primaryKind === 'animation') {
    primaryKeySet.add('animation');
    primaryKeySet.add('stateMachine');
    primaryKeySet.add('rig');
  }

  return {
    all: entries.map((entry) => entry.label),
    secondary: entries
      .filter((entry) => !primaryKeySet.has(entry.key))
      .map((entry) => entry.label),
  };
}

export function getNextOfficialVersionLabel(currentVersion: string | null): string {
  if (!currentVersion) return '1.0.0';
  const parts = currentVersion.split('.').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isSafeInteger(part) || part < 0)) {
    return '1.0.0';
  }
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

export function formatPublicationLabel(publication: TemplatePublication): string {
  switch (publication) {
    case 'private':
      return 'Private Draft';
    case 'official':
      return 'Official';
    case 'shop-draft':
      return 'Shop Draft';
    case 'shop-pending':
      return 'Shop Pending';
    case 'shop-published':
      return 'Shop Published';
  }
}

export interface AdminTemplateFilterOptions {
  readonly searchQuery: string;
  readonly publicationFilter: TemplateLibraryPublicationFilter;
  readonly kindFilter: 'all' | TemplateKind;
}

export function filterAdminTemplateRecords(
  records: readonly TemplatePackageRecord[],
  options: AdminTemplateFilterOptions,
): TemplatePackageRecord[] {
  const query = options.searchQuery.trim().toLowerCase();
  return records.filter((record) => {
    if (record.ownerType !== 'admin') return false;
    if (options.publicationFilter === 'private' && record.publication !== 'private') return false;
    if (options.publicationFilter === 'official' && record.publication !== 'official') return false;
    if (options.kindFilter !== 'all' && record.draft.metadata.kind !== options.kindFilter) {
      return false;
    }
    if (!query) return true;
    const haystack = [
      record.id,
      record.draft.metadata.name,
      record.draft.metadata.author,
      record.draft.metadata.releaseDate,
      record.draft.metadata.description ?? '',
      TEMPLATE_KIND_LABELS[record.draft.metadata.kind],
      record.currentVersion ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}
