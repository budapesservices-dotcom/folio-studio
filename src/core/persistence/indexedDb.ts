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
const COMPONENT_DELETION_RECOVERY_FENCE_PREFIX = 'component-deletion-recovery-fence:';

export interface ComponentDeletionRecoveryJournal {
  readonly version: 1;
  readonly phase: 'recovery-saved' | 'deletion-saved' | 'completed';
  readonly projectId: string;
  readonly originalComponentId: string;
  readonly originalComponentName: string;
  readonly originalMasterUpdatedAt: string;
  readonly recoveryComponentId: string | null;
  /** Project timestamp observed before the first durable Recovery barrier. */
  readonly sourceProjectUpdatedAt?: string;
  /** Project timestamp written alongside the durable recovery copy. */
  readonly recoveryProjectUpdatedAt?: string;
  readonly updatedAt: string;
}

export type ComponentDeletionRecoveryJournalIdentity = Pick<
  ComponentDeletionRecoveryJournal,
  'projectId' | 'originalComponentId' | 'originalComponentName' |
  'originalMasterUpdatedAt' | 'recoveryComponentId'
>;

function isComponentDeletionRecoveryJournal(value: unknown): value is ComponentDeletionRecoveryJournal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 &&
    (record.phase === 'recovery-saved' || record.phase === 'deletion-saved' || record.phase === 'completed') &&
    typeof record.projectId === 'string' && record.projectId.length > 0 &&
    typeof record.originalComponentId === 'string' && record.originalComponentId.length > 0 &&
    typeof record.originalComponentName === 'string' && record.originalComponentName.length > 0 &&
    typeof record.originalMasterUpdatedAt === 'string' && !Number.isNaN(Date.parse(record.originalMasterUpdatedAt)) &&
    (record.recoveryComponentId === null ||
      (typeof record.recoveryComponentId === 'string' && record.recoveryComponentId.length > 0)) &&
    (record.sourceProjectUpdatedAt === undefined ||
      (typeof record.sourceProjectUpdatedAt === 'string' && !Number.isNaN(Date.parse(record.sourceProjectUpdatedAt)))) &&
    (record.recoveryProjectUpdatedAt === undefined ||
      (typeof record.recoveryProjectUpdatedAt === 'string' && !Number.isNaN(Date.parse(record.recoveryProjectUpdatedAt)))) &&
    typeof record.updatedAt === 'string' && !Number.isNaN(Date.parse(record.updatedAt)) &&
    (record.phase !== 'recovery-saved' || typeof record.recoveryComponentId === 'string');
}

function componentRecoveryFenceKey(projectId: string): string {
  return COMPONENT_DELETION_RECOVERY_FENCE_PREFIX + projectId;
}

function getStoredComponent(
  project: unknown,
  componentId: string,
): { id: string; updatedAt?: string } | undefined {
  if (!project || typeof project !== 'object') return undefined;
  const components = (project as { components?: unknown }).components;
  if (!Array.isArray(components)) return undefined;
  return components.find((item): item is { id: string; updatedAt?: string } =>
    !!item && typeof item === 'object' &&
    (item as { id?: unknown }).id === componentId,
  );
}

function matchesCompletedRecoveryFence(project: FolioProject, fence: ComponentDeletionRecoveryJournal): boolean {
  // The fence prevents an older tab from resurrecting the deleted master.
  // The recovery copy remains normal user data and may later be edited/deleted.
  return fence.phase === 'completed' &&
    fence.projectId === project.metadata.id &&
    !getStoredComponent(project, fence.originalComponentId);
}

function sameRecoveryOperation(
  left: ComponentDeletionRecoveryJournal,
  right: ComponentDeletionRecoveryJournal,
): boolean {
  return left.projectId === right.projectId &&
    left.originalComponentId === right.originalComponentId &&
    left.originalComponentName === right.originalComponentName &&
    left.originalMasterUpdatedAt === right.originalMasterUpdatedAt &&
    left.recoveryComponentId === right.recoveryComponentId;
}

function matchesRecoveryJournalIdentity(
  journal: ComponentDeletionRecoveryJournal,
  identity: ComponentDeletionRecoveryJournalIdentity,
): boolean {
  return journal.projectId === identity.projectId &&
    journal.originalComponentId === identity.originalComponentId &&
    journal.originalComponentName === identity.originalComponentName &&
    journal.originalMasterUpdatedAt === identity.originalMasterUpdatedAt &&
    journal.recoveryComponentId === identity.recoveryComponentId;
}

function isIdenticalStoredProjectSnapshot(project: FolioProject, previousProject: unknown): boolean {
  if (!previousProject || typeof previousProject !== 'object') return false;
  try {
    return JSON.stringify(project) === JSON.stringify(previousProject);
  } catch {
    return false;
  }
}

/** Run inside the same readwrite transaction as the project put. */
function validateRecoveryProjectWrite(
  project: FolioProject,
  previousProject: unknown,
  storedJournal: unknown,
  storedFence: unknown,
  incomingJournal: ComponentDeletionRecoveryJournal | null | undefined,
): Error | null {
  const isBufferProject = project.metadata.id === RESERVED_COMPONENT_PROJECT_ID;
  const journalExists = storedJournal !== null && storedJournal !== undefined;
  const fenceExists = storedFence !== null && storedFence !== undefined;
  const validJournal = journalExists && isComponentDeletionRecoveryJournal(storedJournal)
    ? storedJournal
    : null;
  const validFence = fenceExists && isComponentDeletionRecoveryJournal(storedFence)
    ? storedFence
    : null;

  if (journalExists && !validJournal) {
    return new Error('The Component Canvas recovery journal is invalid. No project or buffer data was overwritten.');
  }
  if (fenceExists && !validFence) {
    return new Error('The completed Component Canvas recovery fence is invalid. No project data was overwritten.');
  }

  if (isBufferProject) {
    if (!validJournal) {
      if (incomingJournal?.phase === 'completed') {
        return new Error('The active Component Canvas recovery journal is missing; cleanup was not applied.');
      }
      return null;
    }
    // A tab reloaded during Recovery may debounce the exact same durable buffer.
    // Permit this no-op snapshot only; changed/stale buffer content stays fenced.
    if (!incomingJournal && isIdenticalStoredProjectSnapshot(project, previousProject)) return null;
    if (
      validJournal.phase !== 'deletion-saved' ||
      !incomingJournal ||
      incomingJournal.phase !== 'completed' ||
      !sameRecoveryOperation(validJournal, incomingJournal) ||
      getActiveDocument(project).nodes.length !== 0
    ) {
      return new Error('Component Canvas autosave is paused while a durable deletion is pending. Retry recovery cleanup before writing the buffer.');
    }
    return null;
  }

  const projectId = project.metadata.id;
  if (validJournal && validJournal.projectId !== projectId && incomingJournal) {
    return new Error('Another project has an unfinished Component Canvas recovery. Resolve it before starting a second deletion.');
  }
  if (validJournal?.projectId === projectId) {
    // A reload can schedule an autosave of the exact Recovery snapshot that is
    // already durable. Let that no-op complete, but reject every older/different
    // snapshot until the explicit deletion transition arrives.
    if (!incomingJournal && isIdenticalStoredProjectSnapshot(project, previousProject)) return null;
    if (
      validJournal.phase !== 'recovery-saved' ||
      !incomingJournal ||
      incomingJournal.phase !== 'deletion-saved' ||
      !sameRecoveryOperation(validJournal, incomingJournal)
    ) {
      return new Error('Project autosave is paused while Component Canvas recovery is pending. Complete or cancel the recovery operation first.');
    }
    if (
      validJournal.recoveryProjectUpdatedAt &&
      (previousProject as FolioProject | null)?.metadata?.updatedAt !== validJournal.recoveryProjectUpdatedAt
    ) {
      return new Error('The durable project changed after its recovery copy was saved. The newer project was preserved; deletion was not applied.');
    }
    if (getStoredComponent(project, incomingJournal.originalComponentId) ||
        (incomingJournal.recoveryComponentId !== null && !getStoredComponent(project, incomingJournal.recoveryComponentId))) {
      return new Error('The deletion snapshot does not match the durable recovery copy. The project was not overwritten.');
    }
    return null;
  }

  if (validFence && validFence.projectId === projectId) {
    if (!matchesCompletedRecoveryFence(project, validFence)) {
      return new Error('This tab has an older project snapshot and cannot overwrite a completed Recovery. Reload the latest project first.');
    }
  }

  if (incomingJournal) {
    if (
      incomingJournal.projectId !== projectId ||
      incomingJournal.phase === 'completed'
    ) {
      return new Error('The Component Canvas recovery marker does not match the project being persisted.');
    }
    // A recovery-backed deletion must advance the exact durable recovery
    // journal. Never accept a deletion marker that can bypass a lost/cleared
    // Recovery copy. Clean deletion (recoveryComponentId === null) is separate.
    if (
      incomingJournal.phase === 'deletion-saved' &&
      incomingJournal.recoveryComponentId !== null &&
      (!validJournal ||
        validJournal.phase !== 'recovery-saved' ||
        !sameRecoveryOperation(validJournal, incomingJournal))
    ) {
      return new Error('The durable Recovery copy is missing or does not match this deletion. The original master was preserved.');
    }
    if (incomingJournal.phase === 'recovery-saved') {
      const original = getStoredComponent(project, incomingJournal.originalComponentId);
      const recovered = incomingJournal.recoveryComponentId
        ? getStoredComponent(project, incomingJournal.recoveryComponentId)
        : undefined;
      if (!original || original.updatedAt !== incomingJournal.originalMasterUpdatedAt || !recovered) {
        return new Error('The Recovery snapshot is incomplete or stale. The original project was preserved.');
      }
    } else {
      if (getStoredComponent(project, incomingJournal.originalComponentId) ||
          (incomingJournal.recoveryComponentId !== null && !getStoredComponent(project, incomingJournal.recoveryComponentId))) {
        return new Error('The deletion snapshot does not match its Recovery marker. The original project was preserved.');
      }
    }
    const previous = previousProject as FolioProject | null;
    if (previous && incomingJournal.sourceProjectUpdatedAt &&
        previous.metadata?.updatedAt !== incomingJournal.sourceProjectUpdatedAt) {
      return new Error('The project changed in another tab before Recovery could commit. Reload the latest project and retry.');
    }
    if (previous) {
      const previousOriginal = getStoredComponent(previous, incomingJournal.originalComponentId);
      if (!previousOriginal || previousOriginal.updatedAt !== incomingJournal.originalMasterUpdatedAt) {
        return new Error('The original component master changed in another tab. Recovery was stopped without overwriting the newer project.');
      }
    }
  }

  return null;
}
const CROSS_TAB_LOCK_NAME = 'folio-studio:indexeddb-write';
const CROSS_TAB_CHANNEL_NAME = 'folio-studio:persistence-sync';
const CROSS_TAB_STORAGE_KEY = 'folio-studio:persistence-sync:event';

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

function isExternalPersistenceEvent(value: unknown): value is ExternalPersistenceEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.type === 'project-saved' &&
    typeof record.projectId === 'string' &&
    typeof record.updatedAt === 'string' &&
    typeof record.tabId === 'string' &&
    typeof record.activated === 'boolean';
}

function broadcastProjectSaved(project: FolioProject, activated: boolean): void {
  if (project.metadata.id === RESERVED_COMPONENT_PROJECT_ID) return;
  const payload: ExternalPersistenceEvent = {
    type: 'project-saved',
    projectId: project.metadata.id,
    updatedAt: project.metadata.updatedAt,
    tabId: TAB_SESSION_ID,
    activated,
  };
  const channel = getPersistenceChannel();
  if (channel) {
    try {
      channel.postMessage(payload);
      return;
    } catch {
      // Fall through to the storage-event transport when BroadcastChannel fails.
    }
  }
  try {
    // Storage events are delivered to other tabs, not this writer. The timestamp
    // makes repeated saves observable even when every other field is identical.
    globalThis.localStorage?.setItem(
      CROSS_TAB_STORAGE_KEY,
      JSON.stringify({ ...payload, nonce: Date.now() }),
    );
  } catch {
    // Private browsing or disabled storage may reject localStorage access.
  }
}

/**
 * Subscribes to IndexedDB project commits originating from OTHER open browser tabs.
 * Uses BroadcastChannel where available and a localStorage storage event fallback.
 */
export function subscribeExternalPersistenceSync(
  listener: (event: ExternalPersistenceEvent) => void,
): () => void {
  const deliver = (value: unknown) => {
    if (!isExternalPersistenceEvent(value) || value.tabId === TAB_SESSION_ID) return;
    listener(value);
  };

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }
  const onMessage = (messageEvent: MessageEvent<unknown>) => deliver(messageEvent.data);
  channel?.addEventListener('message', onMessage);

  const onStorage = (event: StorageEvent) => {
    if (event.key !== CROSS_TAB_STORAGE_KEY || !event.newValue) return;
    try {
      deliver(JSON.parse(event.newValue));
    } catch {
      // Ignore malformed cross-tab notifications; they never contain project data.
    }
  };
  globalThis.addEventListener?.('storage', onStorage);

  return () => {
    channel?.removeEventListener('message', onMessage);
    channel?.close();
    globalThis.removeEventListener?.('storage', onStorage);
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
  let transactionGuardError: Error | null = null;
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
      unsubscribe = revisionFence.subscribe(() => {
        if (!revisionFence.isCurrent()) invalidateRevision();
      });
      if (!revisionFence.isCurrent()) {
        invalidateRevision();
        return false;
      }
    }

    await new Promise<void>((resolve, reject) => {
      // Read and validate the recovery marker in the same transaction as every
      // root/buffer write. This remains safe even when Web Locks are unavailable.
      const transaction = database.transaction([PROJECT_STORE, APP_STATE_STORE], 'readwrite');
      activeTransaction = transaction;
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => {
        const error = transaction.error;
        if (transactionGuardError) reject(transactionGuardError);
        else if (!(revisionInvalidated && (!error || error.name === 'AbortError'))) {
          reject(error ?? new Error('Could not save the project.'));
        }
      };
      transaction.onabort = () => {
        const error = transaction.error;
        if (transactionGuardError) reject(transactionGuardError);
        else if (revisionInvalidated && (!error || error.name === 'AbortError')) resolve();
        else reject(error ?? new Error('Project save was cancelled.'));
      };

      if (revisionInvalidated) {
        try { transaction.abort(); } catch { /* onabort / final fence decides the result. */ }
        return;
      }

      const projectStore = transaction.objectStore(PROJECT_STORE);
      const appStateStore = transaction.objectStore(APP_STATE_STORE);
      const previousProjectRequest = projectStore.get(project.metadata.id);
      const journalRequest = appStateStore.get(COMPONENT_DELETION_RECOVERY_KEY);
      const fenceRequest = project.metadata.id === RESERVED_COMPONENT_PROJECT_ID
        ? null
        : appStateStore.get(componentRecoveryFenceKey(project.metadata.id));
      let previousProjectReady = false;
      let journalReady = false;
      let fenceReady = fenceRequest === null;
      let writesStaged = false;

      const stageWritesWhenReady = () => {
        if (writesStaged || !previousProjectReady || !journalReady || !fenceReady) return;
        writesStaged = true;
        const validationError = validateRecoveryProjectWrite(
          project,
          previousProjectRequest.result ?? null,
          journalRequest.result ?? null,
          fenceRequest?.result ?? null,
          componentRecoveryJournal,
        );
        if (validationError) {
          transactionGuardError = validationError;
          try { transaction.abort(); } catch { /* onabort reports the guard error. */ }
          return;
        }

        projectStore.put(project);
        const completedFence = fenceRequest?.result;
        if (
          isComponentDeletionRecoveryJournal(completedFence) &&
          completedFence.phase === 'completed' &&
          completedFence.projectId === project.metadata.id
        ) {
          // Consume the one-time stale-tab fence only after a valid current
          // snapshot is committed; future edits may freely manage the Recovery copy.
          appStateStore.delete(componentRecoveryFenceKey(project.metadata.id));
        }
        if (activate) {
          appStateStore.put({
            key: ACTIVE_PROJECT_RECORD_KEY,
            projectId: project.metadata.id,
          });
          appStateStore.delete(componentRecoveryFenceKey(project.metadata.id));
        }
        if (componentRecoveryJournal !== undefined) {
          if (componentRecoveryJournal === null) {
            appStateStore.delete(COMPONENT_DELETION_RECOVERY_KEY);
          } else if (componentRecoveryJournal.phase === 'completed') {
            appStateStore.put({
              key: componentRecoveryFenceKey(componentRecoveryJournal.projectId),
              ...componentRecoveryJournal,
            });
            appStateStore.delete(COMPONENT_DELETION_RECOVERY_KEY);
          } else {
            appStateStore.put({
              key: COMPONENT_DELETION_RECOVERY_KEY,
              ...componentRecoveryJournal,
            });
          }
        }
      };

      previousProjectRequest.onsuccess = () => {
        previousProjectReady = true;
        stageWritesWhenReady();
      };
      journalRequest.onsuccess = () => {
        journalReady = true;
        stageWritesWhenReady();
      };
      if (fenceRequest) {
        fenceRequest.onsuccess = () => {
          fenceReady = true;
          stageWritesWhenReady();
        };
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
    ...(stored.sourceProjectUpdatedAt ? { sourceProjectUpdatedAt: stored.sourceProjectUpdatedAt } : {}),
    ...(stored.recoveryProjectUpdatedAt ? { recoveryProjectUpdatedAt: stored.recoveryProjectUpdatedAt } : {}),
    updatedAt: stored.updatedAt,
  };
}

/**
 * Clears only the exact, still-cancellable Recovery stage observed by the caller.
 * The read and delete share one readwrite transaction so a stale tab cannot erase
 * a journal another tab has already advanced to deletion-saved.
 */
export function clearComponentDeletionRecoveryJournal(
  expected: ComponentDeletionRecoveryJournalIdentity,
): Promise<boolean> {
  return enqueueProjectWrite(async () => {
    const database = await openDatabase();
    let cleared = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(APP_STATE_STORE, 'readwrite');
        const store = transaction.objectStore(APP_STATE_STORE);
        const request = store.get(COMPONENT_DELETION_RECOVERY_KEY);
        request.onsuccess = () => {
          const stored = request.result;
          if (
            isComponentDeletionRecoveryJournal(stored) &&
            stored.phase === 'recovery-saved' &&
            matchesRecoveryJournalIdentity(stored, expected)
          ) {
            store.delete(COMPONENT_DELETION_RECOVERY_KEY);
            cleared = true;
          }
        };
        request.onerror = () => reject(request.error ?? new Error('Could not inspect the component recovery journal before clearing it.'));
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Could not clear the component recovery journal.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Component recovery journal cleanup was cancelled.'));
      });
      return cleared;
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

