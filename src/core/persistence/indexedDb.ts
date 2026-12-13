import type { ComponentDefinition, FolioPage, FolioProject } from '../document/types';
import { createEmptyDocument } from '../document/factory';
import { getActiveDocument } from '../document/project';
import {
  markProjectRecoveryPersisted,
  migrateProjectToV2WithReport,
} from '../document/migrations';
import { sanitizeProjectNetworkSecrets } from '../document/networkSecrets';
import { requireValidProject, validateProject } from '../document/validation';
import {
  requireValidTemplatePackageRecord,
  type TemplatePackageRecord,
  type TemplatePublication,
} from '../templates/templatePackage';

const DATABASE_NAME = 'folio-studio';
const DATABASE_VERSION = 3;
const PROJECT_STORE = 'projects';
const APP_STATE_STORE = 'app-state';
const TEMPLATE_STORE = 'templates';
const ACTIVE_PROJECT_RECORD_KEY = 'active-project';
const RESERVED_COMPONENT_PROJECT_ID = 'folio-component-canvas';
const COMPONENT_DELETION_RECOVERY_KEY = 'component-deletion-recovery';

export interface ComponentDeletionRecoveryJournal {
  readonly version: 1;
  readonly phase: 'recovery-saved' | 'deletion-saved';
  readonly projectId: string;
  readonly originalComponentId: string;
  readonly originalComponentName: string;
  readonly originalMasterUpdatedAt: string;
  readonly recoveryComponentId: string | null;
  readonly updatedAt: string;
}

function isComponentDeletionRecoveryJournal(value: unknown): value is ComponentDeletionRecoveryJournal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 &&
    (record.phase === 'recovery-saved' || record.phase === 'deletion-saved') &&
    typeof record.projectId === 'string' && record.projectId.length > 0 &&
    typeof record.originalComponentId === 'string' && record.originalComponentId.length > 0 &&
    typeof record.originalComponentName === 'string' && record.originalComponentName.length > 0 &&
    typeof record.originalMasterUpdatedAt === 'string' && !Number.isNaN(Date.parse(record.originalMasterUpdatedAt)) &&
    (record.recoveryComponentId === null ||
      (typeof record.recoveryComponentId === 'string' && record.recoveryComponentId.length > 0)) &&
    typeof record.updatedAt === 'string' && !Number.isNaN(Date.parse(record.updatedAt)) &&
    (record.phase !== 'recovery-saved' || typeof record.recoveryComponentId === 'string');
}
const CROSS_TAB_LOCK_NAME = 'folio-studio:indexeddb-write';
const CROSS_TAB_CHANNEL_NAME = 'folio-studio:persistence-sync';

const TAB_SESSION_ID = `folio-tab-${
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}`;

export interface ExternalPersistenceEvent {
  readonly type: 'project-saved';
  readonly projectId: string;
  readonly updatedAt: string;
  readonly tabId: string;
  readonly activated: boolean;
}

/** Detects browser storage quota exhaustion errors across Chromium, Firefox, and Safari. */
export function isStorageQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
  if (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  ) {
    return true;
  }
  return typeof candidate.message === 'string' && /quota/i.test(candidate.message);
}

let sharedBroadcastChannel: BroadcastChannel | null = null;

function getPersistenceChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== 'function') return null;
  if (!sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedBroadcastChannel;
}

function broadcastProjectSaved(project: FolioProject, activated: boolean): void {
  if (project.metadata.id === RESERVED_COMPONENT_PROJECT_ID) return;
  const channel = getPersistenceChannel();
  if (!channel) return;
  try {
    const payload: ExternalPersistenceEvent = {
      type: 'project-saved',
      projectId: project.metadata.id,
      updatedAt: project.metadata.updatedAt,
      tabId: TAB_SESSION_ID,
      activated,
    };
    channel.postMessage(payload);
  } catch {
    // Ignore detached or unavailable BroadcastChannel environments.
  }
}

/**
 * Subscribes to IndexedDB project commits originating from OTHER open browser tabs.
 * Never fires for writes committed by the current tab.
 */
export function subscribeExternalPersistenceSync(
  listener: (event: ExternalPersistenceEvent) => void,
): () => void {
  if (typeof BroadcastChannel !== 'function') return () => undefined;
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
  } catch {
    return () => undefined;
  }
  const onMessage = (messageEvent: MessageEvent<unknown>) => {
    const data = messageEvent.data;
    if (!data || typeof data !== 'object') return;
    const record = data as Record<string, unknown>;
    if (
      record.type === 'project-saved' &&
      typeof record.projectId === 'string' &&
      typeof record.updatedAt === 'string' &&
      typeof record.tabId === 'string' &&
      typeof record.activated === 'boolean' &&
      record.tabId !== TAB_SESSION_ID
    ) {
      listener(record as unknown as ExternalPersistenceEvent);
    }
  };
  channel.addEventListener('message', onMessage);
  return () => {
    channel.removeEventListener('message', onMessage);
    channel.close();
  };
}

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in globalThis)) {
    return Promise.reject(new Error('IndexedDB is not available in this browser.'));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROJECT_STORE)) {
        database.createObjectStore(PROJECT_STORE, { keyPath: 'metadata.id' });
      }
      if (!database.objectStoreNames.contains(APP_STATE_STORE)) {
        database.createObjectStore(APP_STATE_STORE, { keyPath: 'key' });
      }
      if (!database.objectStoreNames.contains(TEMPLATE_STORE)) {
        database.createObjectStore(TEMPLATE_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the Folio database.'));
    request.onblocked = () => reject(new Error('The Folio database is blocked by another open tab.'));
  });
}

let projectWriteQueue: Promise<void> = Promise.resolve();
const persistedProjectRevisions = new Map<string, number>();

function runWithCrossTabLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> } } | undefined)?.locks;
  if (locks && typeof locks.request === 'function') {
    return locks.request(CROSS_TAB_LOCK_NAME, operation);
  }
  return operation();
}

function enqueueProjectWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = projectWriteQueue.then(() => runWithCrossTabLock(operation));
  projectWriteQueue = result.then(() => undefined, () => undefined);
  return result;
}

interface ProjectRevisionFence {
  isCurrent: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

async function persistProjectUnlocked(
  input: FolioProject,
  activate: boolean,
  revisionFence?: ProjectRevisionFence,
  alreadyValidated = false,
  componentRecoveryJournal?: ComponentDeletionRecoveryJournal | null,
): Promise<boolean> {
  const project = alreadyValidated ? input : requireValidProject(sanitizeProjectNetworkSecrets(input));
  if (activate && project.metadata.id === RESERVED_COMPONENT_PROJECT_ID) {
    throw new Error('The Component Canvas workspace cannot be activated as a root project.');
  }

  const database = await openDatabase();
  let revisionInvalidated = false;
  let activeTransaction: IDBTransaction | null = null;
  let unsubscribe: () => void = () => undefined;

  const invalidateRevision = () => {
    if (revisionInvalidated) return;
    revisionInvalidated = true;
    try {
      activeTransaction?.abort();
    } catch {
      // A transaction that has already completed cannot be rolled back.
      // The post-transaction revision fence still prevents a false "saved".
    }
  };

  try {
    if (revisionFence) {
      // Subscribe before the post-open check. The active listener then remains
      // installed until the transaction settles, allowing revision changes to
      // abort a staged readwrite transaction rather than merely relabel it.
      unsubscribe = revisionFence.subscribe(() => {
        if (!revisionFence.isCurrent()) invalidateRevision();
      });
      if (!revisionFence.isCurrent()) {
        invalidateRevision();
        return false;
      }
    }

    await new Promise<void>((resolve, reject) => {
      const stores = activate || componentRecoveryJournal !== undefined
        ? [PROJECT_STORE, APP_STATE_STORE]
        : PROJECT_STORE;
      const transaction = database.transaction(stores, 'readwrite');
      activeTransaction = transaction;
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => {
        const error = transaction.error;
        // Ignore only the AbortError caused by our own revision invalidation.
        // A quota, I/O, or other real transaction failure remains an error,
        // even if a revision update happens around the same time.
        if (!(revisionInvalidated && (!error || error.name === 'AbortError'))) {
          reject(error ?? new Error('Could not save the project.'));
        }
      };
      transaction.onabort = () => {
        const error = transaction.error;
        if (revisionInvalidated && (!error || error.name === 'AbortError')) resolve();
        else reject(error ?? new Error('Project save was cancelled.'));
      };

      if (revisionInvalidated) {
        try { transaction.abort(); } catch { /* onabort / final fence decides the result. */ }
        return;
      }

      transaction.objectStore(PROJECT_STORE).put(project);
      if (activate) {
        transaction.objectStore(APP_STATE_STORE).put({
          key: ACTIVE_PROJECT_RECORD_KEY,
          projectId: project.metadata.id,
        });
      }
      if (componentRecoveryJournal !== undefined) {
        const appStateStore = transaction.objectStore(APP_STATE_STORE);
        if (componentRecoveryJournal === null) {
          appStateStore.delete(COMPONENT_DELETION_RECOVERY_KEY);
        } else {
          appStateStore.put({
            key: COMPONENT_DELETION_RECOVERY_KEY,
            ...componentRecoveryJournal,
          });
        }
      }
    });
    if (!revisionInvalidated) {
      broadcastProjectSaved(project, activate);
    }
    return !revisionInvalidated;
  } finally {
    unsubscribe();
    database.close();
  }
}

export function saveProject(input: FolioProject, projectRevision?: number): Promise<void> {
  const project = requireValidProject(sanitizeProjectNetworkSecrets(input));
  return enqueueProjectWrite(async () => {
    const persistedRevision = persistedProjectRevisions.get(project.metadata.id);
    if (projectRevision !== undefined && persistedRevision !== undefined && projectRevision < persistedRevision) return;
    await persistProjectUnlocked(project, false, undefined, true);
    if (projectRevision !== undefined) {
      persistedProjectRevisions.set(project.metadata.id, Math.max(projectRevision, persistedRevision ?? projectRevision));
    }
  });
}

/**
 * Main Canvas autosaves are fenced at queue entry, after openDatabase(), while
 * the readwrite transaction is active, and once more after transaction
 * completion. A canonical revision notification aborts an in-flight write;
 * a change after transaction completion is reported as stale so the newer
 * canonical snapshot can be autosaved by its own effect.
 *
 * Component Canvas deliberately continues to use its independent saveProject
 * path and does not participate in the canonical Main Canvas revision fence.
 */
export interface RevisionFencedProjectSaveResult {
  readonly status: 'saved' | 'stale';
}

export function saveProjectIfRevisionCurrent(
  input: FolioProject,
  projectRevision: number,
  getCanonicalRevision: () => number,
  subscribeToCanonicalRevision: (listener: () => void) => () => void,
): Promise<RevisionFencedProjectSaveResult> {
  const project = requireValidProject(sanitizeProjectNetworkSecrets(input));
  return enqueueProjectWrite(async () => {
    const persistedRevision = persistedProjectRevisions.get(project.metadata.id);
    const isCurrent = () => getCanonicalRevision() === projectRevision;
    if (!isCurrent() ||
        (persistedRevision !== undefined && projectRevision < persistedRevision)) {
      return { status: 'stale' };
    }

    const persisted = await persistProjectUnlocked(project, false, {
      isCurrent,
      subscribe: subscribeToCanonicalRevision,
    }, true);
    // The transaction may have committed just before a newer revision was
    // published. Never return saved unless this final read still matches.
    if (!persisted || !isCurrent()) return { status: 'stale' };

    persistedProjectRevisions.set(
      project.metadata.id,
      Math.max(projectRevision, persistedRevision ?? projectRevision),
    );
    return { status: 'saved' };
  });
}

/** Serializes a multi-transaction barrier against every ordinary project save. */
export function withProjectWriteLock<T>(
  operation: (persist: (
    project: FolioProject,
    projectRevision?: number,
    componentRecoveryJournal?: ComponentDeletionRecoveryJournal | null,
  ) => Promise<void>) => Promise<T>,
): Promise<T> {
  return enqueueProjectWrite(() => {
    // Each project has its own durable revision fence. A component recovery
    // barrier writes both the root project and the separate canvas buffer.
    const durableRevisions = new Map<string, number>();
    return operation(async (input, projectRevision, componentRecoveryJournal) => {
      const project = requireValidProject(sanitizeProjectNetworkSecrets(input));
      const projectId = project.metadata.id;
      const latestDurableRevision = durableRevisions.has(projectId)
        ? durableRevisions.get(projectId)
        : persistedProjectRevisions.get(projectId);
      if (
        projectRevision !== undefined &&
        latestDurableRevision !== undefined &&
        projectRevision < latestDurableRevision
      ) {
        throw new Error(
          `Refusing to persist stale project revision ${projectRevision}; latest durable revision is ${latestDurableRevision}.`,
        );
      }

      await persistProjectUnlocked(project, false, undefined, true, componentRecoveryJournal);
      if (projectRevision !== undefined) {
        const nextDurableRevision = Math.max(projectRevision, latestDurableRevision ?? projectRevision);
        durableRevisions.set(projectId, nextDurableRevision);
        persistedProjectRevisions.set(projectId, nextDurableRevision);
      }
    });
  });
}

export async function loadComponentDeletionRecoveryJournal(): Promise<ComponentDeletionRecoveryJournal | null> {
  const database = await openDatabase();
  let stored: unknown = null;
  try {
    stored = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(APP_STATE_STORE, 'readonly');
      const request = transaction.objectStore(APP_STATE_STORE).get(COMPONENT_DELETION_RECOVERY_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error('Could not read the component recovery journal.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Component recovery journal read was cancelled.'));
    });
  } finally {
    database.close();
  }
  if (stored === null) return null;
  if (!isComponentDeletionRecoveryJournal(stored)) {
    throw new Error('The saved component recovery journal is invalid. Your project and Component Canvas buffer were not changed.');
  }
  return {
    version: stored.version,
    phase: stored.phase,
    projectId: stored.projectId,
    originalComponentId: stored.originalComponentId,
    originalComponentName: stored.originalComponentName,
    originalMasterUpdatedAt: stored.originalMasterUpdatedAt,
    recoveryComponentId: stored.recoveryComponentId,
    updatedAt: stored.updatedAt,
  };
}

export function clearComponentDeletionRecoveryJournal(): Promise<void> {
  return enqueueProjectWrite(async () => {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(APP_STATE_STORE, 'readwrite');
        transaction.objectStore(APP_STATE_STORE).delete(COMPONENT_DELETION_RECOVERY_KEY);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Could not clear the component recovery journal.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Component recovery journal cleanup was cancelled.'));
      });
    } finally {
      database.close();
    }
  });
}

/**
 * Persist a project and mark it active in the same IndexedDB transaction.
 * The pointer cannot commit unless the validated project record commits too.
 */
export function saveProjectAndActivate(input: FolioProject): Promise<void> {
  const project = requireValidProject(sanitizeProjectNetworkSecrets(input));
  return enqueueProjectWrite(async () => {
    await persistProjectUnlocked(project, true);
    persistedProjectRevisions.delete(project.metadata.id);
  });
}

export interface ListTemplatePackageOptions {
  readonly publication?: TemplatePublication;
  readonly ownerType?: TemplatePackageRecord['ownerType'];
  readonly kind?: TemplatePackageRecord['draft']['metadata']['kind'];
}

/**
 * Saves one Template Package without activating or modifying the current project.
 * The permanent template ID is the IndexedDB key, so editing a template updates
 * its existing record rather than creating a duplicate.
 */
export function saveTemplatePackageRecord(input: TemplatePackageRecord): Promise<void> {
  const record = requireValidTemplatePackageRecord(input);
  return runWithCrossTabLock(async () => {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(TEMPLATE_STORE, 'readwrite');
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Could not save the template package.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Template package save was cancelled.'));
        transaction.objectStore(TEMPLATE_STORE).put(record);
      });
    } finally {
      database.close();
    }
  });
}

/** Loads a template by its permanent identity. Returns null when it does not exist. */
export async function loadTemplatePackageRecord(id: string): Promise<TemplatePackageRecord | null> {
  if (!id) return null;
  const database = await openDatabase();
  let stored: unknown;
  try {
    stored = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(TEMPLATE_STORE, 'readonly');
      const request = transaction.objectStore(TEMPLATE_STORE).get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error('Could not load the template package.'));
    });
  } finally {
    database.close();
  }
  return stored === null ? null : requireValidTemplatePackageRecord(stored);
}

/** Lists locally stored packages newest-edited first, with optional library filters. */
export async function listTemplatePackageRecords(
  options: ListTemplatePackageOptions = {},
): Promise<TemplatePackageRecord[]> {
  const database = await openDatabase();
  let stored: unknown[];
  try {
    stored = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(TEMPLATE_STORE, 'readonly');
      const request = transaction.objectStore(TEMPLATE_STORE).getAll();
      request.onsuccess = () => resolve((request.result as unknown[]) ?? []);
      request.onerror = () => reject(request.error ?? new Error('Could not list template packages.'));
    });
  } finally {
    database.close();
  }

  const records: TemplatePackageRecord[] = [];
  for (const item of stored) {
    try {
      const record = requireValidTemplatePackageRecord(item);
      if (options.publication && record.publication !== options.publication) continue;
      if (options.ownerType && record.ownerType !== options.ownerType) continue;
      if (options.kind && record.draft.metadata.kind !== options.kind) continue;
      records.push(record);
    } catch (error) {
      // A damaged record must not hide healthy templates from the library.
      console.warn('Folio skipped an invalid template package record:', error);
    }
  }
  records.sort((a, b) => b.draft.updatedAt.localeCompare(a.draft.updatedAt));
  return records;
}

/**
 * Deletes local drafts only. Published Official and Shop records must be archived
 * through a publication workflow instead of being silently removed from history.
 */
export function deleteTemplatePackageRecord(id: string): Promise<void> {
  if (!id) return Promise.resolve();
  return runWithCrossTabLock(async () => {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(TEMPLATE_STORE, 'readwrite');
        const store = transaction.objectStore(TEMPLATE_STORE);
        let blockedError: Error | null = null;
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result === undefined) return;
          try {
            const record = requireValidTemplatePackageRecord(request.result);
            if (record.publication === 'official' || record.publication === 'shop-published') {
              blockedError = new Error('Published templates must be archived instead of deleted.');
              transaction.abort();
              return;
            }
            store.delete(id);
          } catch (error) {
            blockedError = error instanceof Error ? error : new Error('The template package is invalid.');
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(blockedError ?? transaction.error ?? new Error('Could not delete the template package.'));
        transaction.onabort = () => reject(blockedError ?? transaction.error ?? new Error('Template package deletion was cancelled.'));
      });
    } finally {
      database.close();
    }
  });
}

/**
 * Deletes a stored project record from IndexedDB inside the serialized write queue.
 * Never removes the reserved Component Canvas buffer record.
 */
export function deleteProjectById(projectId: string): Promise<void> {
  if (!projectId || projectId === RESERVED_COMPONENT_PROJECT_ID) {
    return Promise.resolve();
  }
  return enqueueProjectWrite(async () => {
    const database = await openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(PROJECT_STORE, 'readwrite');
        transaction.objectStore(PROJECT_STORE).delete(projectId);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Could not delete the project record.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Project deletion was cancelled.'));
      });
      persistedProjectRevisions.delete(projectId);
    } finally {
      database.close();
    }
  });
}

export async function loadProjectById(projectId: string): Promise<FolioProject | null> {
  const database = await openDatabase();
  let stored: unknown;

  try {
    stored = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(PROJECT_STORE, 'readonly');
      const request = transaction.objectStore(PROJECT_STORE).get(projectId);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error('Could not load the requested project.'));
    });
  } finally {
    database.close();
  }

  if (stored === null) return null;
  const migration = migrateProjectToV2WithReport(stored);
  const project = migration.project;
  const needsPersist =
    migration.mutated ||
    (stored as { formatVersion?: unknown }).formatVersion !== project.formatVersion;
  if (needsPersist) {
    await saveProject(project);
    if (migration.boneAnimationRecovery.entries.length > 0) {
      markProjectRecoveryPersisted(project.metadata.id);
    }
  }
  return project;
}

function readLegacyWorkspacePages(): Array<{ id: string; name: string; route: string }> {
  try {
    const raw = window.localStorage.getItem('folio.pages');
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((page): page is { id: string; name: string; route: string } => {
      if (typeof page !== 'object' || page === null) return false;
      const item = page as Record<string, unknown>;
      return typeof item.id === 'string' && typeof item.name === 'string' &&
        typeof (item.path ?? item.route) === 'string';
    }).map((page) => {
      const item = page as unknown as Record<string, unknown>;
      return {
        id: String(item.id),
        name: String(item.name),
        route: String(item.path ?? item.route),
      };
    });
  } catch {
    return [];
  }
}

function readLegacyPageSnapshot(pageId: string): unknown | null {
  try {
    const raw = window.localStorage.getItem(`folio.page-project:${pageId}`);
    return raw ? JSON.parse(raw) as unknown : null;
  } catch {
    return null;
  }
}

function migrateLegacyWorkspace(
  baseProject: FolioProject,
  legacyPageRecords: Array<{ id: string; metadata: { id: string }; project: FolioProject }>,
): FolioProject {
  let legacyPages = readLegacyWorkspacePages();
  if (legacyPages.length === 0) {
    legacyPages = legacyPageRecords.map(({ id, project }) => ({
      id: id.slice('folio-page-'.length),
      name: getActiveDocument(project).name,
      route: `/${getActiveDocument(project).name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
    }));
  }
  if (!legacyPages.some((page) => page.id === 'main')) {
    legacyPages.unshift({ id: 'main', name: 'Main Page', route: '/' });
  }

  const pageById = new Map(legacyPageRecords.map((record) => [record.id, record.project]));
  const seenIds = new Set<string>();
  const seenRoutes = new Set<string>();
  const pages: FolioPage[] = [];

  for (const legacyPage of legacyPages) {
    if (seenIds.has(legacyPage.id)) continue;
    let route = legacyPage.route.startsWith('/') ? legacyPage.route : `/${legacyPage.route}`;
    if (seenRoutes.has(route)) continue;

    const snapshot = readLegacyPageSnapshot(legacyPage.id);
    let sourceProject: FolioProject | null = null;
    if (snapshot) {
      try { sourceProject = migrateProjectToV2WithReport(snapshot, { recordDiagnostics: false }).project; } catch { sourceProject = null; }
    }
    sourceProject ??= pageById.get(`folio-page-${legacyPage.id}`) ?? null;

    const sourceDocument = sourceProject
      ? getActiveDocument(sourceProject)
      : legacyPage.id === 'main'
        ? getActiveDocument(baseProject)
        : null;
    const pageDocument = sourceDocument
      ? { ...sourceDocument, name: legacyPage.name, nodes: sourceDocument.nodes.map((node) => ({ ...node })) }
      : { ...createEmptyDocument(legacyPage.name, getActiveDocument(baseProject).width, getActiveDocument(baseProject).height),
          background: getActiveDocument(baseProject).background };

    pages.push({
      id: legacyPage.id,
      name: legacyPage.name,
      route,
      document: pageDocument,
    });
    seenIds.add(legacyPage.id);
    seenRoutes.add(route);
  }

  if (pages.length === 0) pages.push(...baseProject.pages);
  const requestedActivePage = (() => {
    try { return window.localStorage.getItem('folio.active-page'); } catch { return null; }
  })();
  const activePageId = pages.some((page) => page.id === requestedActivePage)
    ? requestedActivePage as string
    : pages.some((page) => page.id === baseProject.activePageId)
      ? baseProject.activePageId
      : pages[0].id;

  const components: ComponentDefinition[] = [...baseProject.components];
  try {
    const raw = window.localStorage.getItem('folio.component-rack');
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      const migrated: ComponentDefinition[] = [];
      for (const item of parsed) {
        if (typeof item !== 'object' || item === null) continue;
        const legacy = item as Record<string, unknown>;
        if (typeof legacy.id !== 'string' || typeof legacy.name !== 'string' ||
            !Array.isArray(legacy.nodes) || legacy.nodes.length === 0) continue;
        const nodes = legacy.nodes as FolioProject['pages'][number]['document']['nodes'];
        const minX = Math.min(...nodes.map((node) => node.x));
        const minY = Math.min(...nodes.map((node) => node.y));
        const maxX = Math.max(...nodes.map((node) => node.x + node.width));
        const maxY = Math.max(...nodes.map((node) => node.y + node.height));
        const updatedAt = typeof legacy.updatedAt === 'string' ? legacy.updatedAt : new Date().toISOString();
        const candidate: ComponentDefinition = {
          id: legacy.id,
          name: legacy.name,
          document: {
            ...createEmptyDocument(legacy.name, Math.max(1, maxX - minX), Math.max(1, maxY - minY)),
            background: '#00000000',
            nodes: nodes.map((node) => ({ ...node, x: node.x - minX, y: node.y - minY })),
          },
          createdAt: updatedAt,
          updatedAt,
        };
        if (components.some((component) => component.id === candidate.id) ||
            migrated.some((component) => component.id === candidate.id)) continue;
        const candidateProject = {
          ...baseProject,
          activePageId,
          pages,
          components: [...components, ...migrated, candidate],
        };
        if (validateProject(candidateProject).ok) migrated.push(candidate);
      }
      components.push(...migrated);
    }
  } catch {
    // An invalid legacy rack is ignored; the project document remains usable.
  }

  let projectName = baseProject.metadata.name;
  try {
    projectName = window.localStorage.getItem('folio.project-name')?.trim() || projectName;
  } catch { /* use the name already stored in IndexedDB */ }

  return {
    ...baseProject,
    metadata: { ...baseProject.metadata, name: projectName },
    activePageId,
    pages,
    components,
  };
}

async function deleteLegacyPageProjects(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(PROJECT_STORE, 'readwrite');
      const store = transaction.objectStore(PROJECT_STORE);
      ids.forEach((id) => store.delete(id));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not clean up migrated page records.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Page record cleanup was cancelled.'));
    });
  } finally {
    database.close();
  }
}

function clearLegacyWorkspaceStorage(pageIds: string[]): void {
  try {
    window.localStorage.removeItem('folio.pages');
    window.localStorage.removeItem('folio.active-page');
    window.localStorage.removeItem('folio.component-rack');
    window.localStorage.removeItem('folio.project-name');
    pageIds.forEach((pageId) => window.localStorage.removeItem(`folio.page-project:${pageId}`));
  } catch {
    // The migrated project is already persisted; stale legacy keys are harmless.
  }
}

export async function loadMostRecentProject(): Promise<FolioProject | null> {
  const database = await openDatabase();
  let storedProjects: unknown[];
  let activePointer: unknown;

  try {
    const storedState = await new Promise<{ projects: unknown[]; activePointer: unknown }>((resolve, reject) => {
      const transaction = database.transaction([PROJECT_STORE, APP_STATE_STORE], 'readonly');
      const projectsRequest = transaction.objectStore(PROJECT_STORE).getAll();
      const activeRequest = transaction.objectStore(APP_STATE_STORE).get(ACTIVE_PROJECT_RECORD_KEY);
      let projects: unknown[] = [];
      let pointer: unknown;

      projectsRequest.onsuccess = () => { projects = projectsRequest.result as unknown[]; };
      activeRequest.onsuccess = () => { pointer = activeRequest.result; };
      transaction.oncomplete = () => resolve({ projects, activePointer: pointer });
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not load saved projects.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Project loading was cancelled.'));
    });
    storedProjects = storedState.projects;
    activePointer = storedState.activePointer;
  } finally {
    database.close();
  }

  const records = storedProjects.filter((stored) => {
    if (typeof stored !== 'object' || stored === null) return false;
    const id = (stored as { metadata?: { id?: unknown } }).metadata?.id;
    return typeof id === 'string' && id !== RESERVED_COMPONENT_PROJECT_ID;
  });
  if (records.length === 0) return null;

  const rootRecords = records.filter((stored) => {
    const id = (stored as { metadata: { id: string } }).metadata.id;
    return !id.startsWith('folio-page-');
  });
  const candidates = rootRecords.length > 0 ? rootRecords : records;
  candidates.sort((a, b) => {
    const aDate = Date.parse((a as { metadata?: { updatedAt?: string } }).metadata?.updatedAt ?? '');
    const bDate = Date.parse((b as { metadata?: { updatedAt?: string } }).metadata?.updatedAt ?? '');
    return bDate - aDate;
  });

  const activeProjectId = typeof activePointer === 'object' && activePointer !== null
    && typeof (activePointer as { projectId?: unknown }).projectId === 'string'
    ? (activePointer as { projectId: string }).projectId
    : null;
  const pointedProject = activeProjectId
    ? rootRecords.find((stored) => (stored as { metadata: { id: string } }).metadata.id === activeProjectId)
    : undefined;

  // Ignore dangling, malformed and reserved-workspace pointers. Fall back across
  // candidates in newest-first order so a single corrupted record never blocks
  // recovery of an older valid autosave.
  let baseStored: unknown | undefined;
  let project: FolioProject | null = null;
  let baseMigrationMutated = false;
  let baseHadBoneRecovery = false;
  const orderedCandidates = pointedProject
    ? [pointedProject, ...candidates.filter((item) => item !== pointedProject)]
    : candidates;
  for (const candidate of orderedCandidates) {
    try {
      const migration = migrateProjectToV2WithReport(candidate);
      project = migration.project;
      baseMigrationMutated = migration.mutated;
      baseHadBoneRecovery = migration.boneAnimationRecovery.entries.length > 0;
      baseStored = candidate;
      break;
    } catch {
      continue;
    }
  }
  if (!baseStored || !project) return null;

  const legacyPageRecords = records
    .filter((stored) => {
      const id = (stored as { metadata: { id: string } }).metadata.id;
      return id.startsWith('folio-page-') && id !== project!.metadata.id;
    })
    .flatMap((stored) => {
      const id = (stored as { metadata: { id: string } }).metadata.id;
      try {
        return [{
          id,
          metadata: (stored as { metadata: { id: string } }).metadata,
          project: migrateProjectToV2WithReport(stored, { recordDiagnostics: false }).project,
        }];
      } catch {
        return [];
      }
    });

  const isLegacyProject = (baseStored as { formatVersion?: unknown }).formatVersion !== 2;
  const hasLegacySplitWorkspace = legacyPageRecords.length > 0 || (() => {
    try {
      return Boolean(window.localStorage.getItem('folio.pages') ||
        window.localStorage.getItem('folio.component-rack') ||
        window.localStorage.getItem('folio.page-project:main'));
    } catch { return false; }
  })();

  if (isLegacyProject || hasLegacySplitWorkspace) {
    const oldPageIds = [...new Set([
      ...readLegacyWorkspacePages().map((page) => page.id),
      ...legacyPageRecords.map((record) => record.id.slice('folio-page-'.length)),
    ])];
    project = migrateLegacyWorkspace(project, legacyPageRecords);
    await saveProject(project);
    if (baseHadBoneRecovery) {
      markProjectRecoveryPersisted(project.metadata.id);
    }
    try {
      await deleteLegacyPageProjects(legacyPageRecords.map((record) => record.id));
    } catch (error) {
      // The unified project is already safe; a cleanup failure must not abort hydration.
      console.warn('Folio could not remove stale legacy page records:', error);
    }
    clearLegacyWorkspaceStorage(oldPageIds.length > 0 ? oldPageIds : ['main', '404']);
  } else if (baseMigrationMutated || (baseStored as { formatVersion?: unknown }).formatVersion !== 2) {
    await saveProject(project);
    if (baseHadBoneRecovery) {
      markProjectRecoveryPersisted(project.metadata.id);
    }
  }

  return project;
}

export interface LocalProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly pageCount: number;
  readonly componentCount: number;
  readonly applicationCount: number;
  readonly assetCount: number;
}

/** Builds a lightweight summary row for any Folio project in the Local Project Library. */
export function summarizeLocalProject(project: FolioProject): LocalProjectSummary {
  return {
    id: project.metadata.id,
    name: project.metadata.name,
    updatedAt: project.metadata.updatedAt,
    createdAt: project.metadata.createdAt,
    pageCount: project.pages.length,
    componentCount: project.components.length,
    applicationCount: Math.max(1, project.applications?.length ?? 1),
    assetCount: project.assets.length,
  };
}

/**
 * Lists all saved Folio projects in the browser's local IndexedDB database
 * (100% offline, zero external backend or billing), sorted newest-first.
 */
export async function listSavedProjects(): Promise<LocalProjectSummary[]> {
  if (!('indexedDB' in globalThis)) {
    return [];
  }
  const database = await openDatabase();
  let storedProjects: unknown[] = [];
  try {
    storedProjects = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(PROJECT_STORE, 'readonly');
      const request = transaction.objectStore(PROJECT_STORE).getAll();
      request.onsuccess = () => resolve((request.result as unknown[]) ?? []);
      request.onerror = () => reject(request.error ?? new Error('Could not list local projects.'));
    });
  } finally {
    database.close();
  }

  const summaries: LocalProjectSummary[] = [];
  for (const record of storedProjects) {
    if (!record || typeof record !== 'object') continue;
    const rawId = (record as { metadata?: { id?: unknown } }).metadata?.id;
    if (
      typeof rawId !== 'string' ||
      rawId === RESERVED_COMPONENT_PROJECT_ID ||
      rawId.startsWith('folio-page-')
    ) {
      continue;
    }
    try {
      const normalized = migrateProjectToV2WithReport(record, { recordDiagnostics: false }).project;
      summaries.push(summarizeLocalProject(normalized));
    } catch {
      // Skip malformed records so one corrupt entry never hides valid projects.
    }
  }

  summaries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return summaries;
}

/**
 * Saves an independent copy/snapshot of a project into local IndexedDB with a
 * fresh project ID and sanitized network secrets (zero raw credentials stored).
 */
export async function saveProjectCopy(
  input: FolioProject,
  copyName?: string,
): Promise<FolioProject> {
  const sanitized = sanitizeProjectNetworkSecrets(input);
  const now = new Date().toISOString();
  const nextId =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? `folio-${globalThis.crypto.randomUUID()}`
      : `folio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const trimmedName = copyName?.trim() || `${sanitized.metadata.name} (Copy)`;
  const cloned: FolioProject = requireValidProject({
    ...structuredClone(sanitized),
    metadata: {
      ...sanitized.metadata,
      id: nextId,
      name: trimmedName,
      createdAt: now,
      updatedAt: now,
    },
  });
  await saveProject(cloned);
  return cloned;
}

