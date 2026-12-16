import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { collectNodeMediaFillAssetIds } from '../../core/document/mediaFill';
import type { RefObject } from 'preact';
import { createEmptyDocument } from '../../core/document/factory';
import {
  buildComponentDefinitionFromNodes,
  extractComponentAnimationsFromClips,
} from '../../core/document/components';
import { getActiveApplication, getActiveApplicationId } from '../../core/document/applications';
import { getActiveDocument } from '../../core/document/project';
import type {
  AssetReference,
  ComponentDefinition,
  ComponentScope,
  DesignNode,
  FolioDocument,
  FolioProject,
} from '../../core/document/types';
import { hydrateProjectAssetsToStore } from '../../core/persistence/assetStore';
import {
  clearComponentDeletionRecoveryJournal,
  loadComponentDeletionRecoveryJournal,
  loadProjectById,
  saveProject,
  subscribeExternalPersistenceSync,
  withProjectWriteLock,
} from '../../core/persistence/indexedDb';
import { createDebouncedAutosave } from '../debouncedAutosave';
import { activateModalDialog, trapModalDialogKeydown } from '../modalFocus';
import type { CanonicalEditorStore } from '../editorStore';
import type { EditorState } from '../editorReducer';
import type { MainCanvasCommandClient, WorkspaceCommandClient } from '../mainCanvasCommandClient';
import type { EditorTarget } from '../editorContext';
import { mergeProjectAssets } from '../renderSelectionToSvg';
import type { WindowId } from '../windowManager';
import {
  acknowledgeComponentCanvasMetadataUpdate,
  advanceComponentCanvasSyncSession,
  createComponentCanvasBufferProject,
  createComponentCanvasSyncAction,
  createComponentCanvasSyncSession,
  markComponentCanvasMasterMissing,
  reconcileComponentCanvasSyncSession,
  shouldProtectComponentCanvasBuffer,
  type ComponentCanvasSyncSession,
} from '../componentCanvasSync';
import {
  deleteComponentAfterDurableRecovery,
  deleteComponentDurably,
  recoverAndDeleteComponentDurably,
  requestComponentDeletion,
} from '../componentDeletion';

export type ComponentRecoveryStatus = 'none' | 'missing' | 'returned' | 'conflict' | 'switch-pending';
export type ComponentDeletionMode = 'recovery' | 'clean' | 'cleanup';

export interface UseComponentMasterLifecycleOptions {
  canonicalStore: CanonicalEditorStore;
  mainCommandClient: MainCanvasCommandClient;
  componentCommandClient: WorkspaceCommandClient;
  state: EditorState;
  componentState: EditorState;
  componentInitialProject: FolioProject;
  isProjectLoaded: boolean;
  appShellRef: RefObject<HTMLDivElement>;
  focusWindow: (id: WindowId) => void;
  setActiveEditorId: (target: EditorTarget) => void;
  setComponentCanvasClosed: (closed: boolean) => void;
  setComponentCanvasMinimized: (minimized: boolean) => void;
  setInspectorVisible: (visible: boolean) => void;
  setComponentRackOpen: (open: boolean) => void;
  closePagesRack: () => void;
  closeComponentRack: () => void;
  onOpenAnimationWorkspace?: () => void;
  onCloseAnimationWorkspace?: () => void;
  onCenterComponentCanvas?: (docWidth: number, docHeight: number) => void;
  setNotice: (message: string) => void;
}

export function useComponentMasterLifecycle({
  canonicalStore,
  mainCommandClient,
  componentCommandClient,
  state,
  componentState,
  componentInitialProject,
  isProjectLoaded,
  appShellRef,
  focusWindow,
  setActiveEditorId,
  setComponentCanvasClosed,
  setComponentCanvasMinimized,
  setInspectorVisible,
  setComponentRackOpen,
  closePagesRack,
  closeComponentRack,
  onOpenAnimationWorkspace,
  onCloseAnimationWorkspace,
  onCenterComponentCanvas,
  setNotice,
}: UseComponentMasterLifecycleOptions) {
  const [componentReady, setComponentReady] = useState(false);
  const componentSyncSessionRef = useRef<ComponentCanvasSyncSession | null>(null);
  const [editingComponentId, setEditingComponentId] = useState<string | null>(null);
  const [renamingComponentId, setRenamingComponentId] = useState<string | null>(null);
  const [componentNameDraft, setComponentNameDraft] = useState('');
  const [componentRecoveryStatus, setComponentRecoveryStatus] = useState<ComponentRecoveryStatus>('none');
  const [pendingComponentOpenId, setPendingComponentOpenId] = useState<string | null>(null);
  const pendingComponentTargetSurfaceRef = useRef<'design' | 'animation'>('design');
  const pendingCreateComponentTargetSurfaceRef = useRef<{ targetSurface: 'design' | 'animation'; projectId: string } | null>(null);
  const [pendingComponentDeletion, setPendingComponentDeletion] = useState<ComponentDefinition | null>(null);
  const [componentDeletionDialogOpen, setComponentDeletionDialogOpen] = useState(false);
  const [componentDeletionMode, setComponentDeletionMode] = useState<ComponentDeletionMode>('recovery');
  const [componentDeletionBusy, setComponentDeletionBusy] = useState(false);
  const [componentCleanupPending, setComponentCleanupPending] = useState(false);
  const [durableRecoveryComponentId, setDurableRecoveryComponentId] = useState<string | null>(null);
  const pendingComponentDeletionRef = useRef(false);
  const componentRecoveryJournalHydratedRef = useRef(false);
  const recoveredDeletionAfterRestartRef = useRef(false);
  const componentSyncPauseAfterCancelRef = useRef<FolioDocument | null>(null);
  const deletionModalHostRef = useRef<HTMLDivElement | null>(null);
  const deletionDialogRef = useRef<HTMLElement | null>(null);
  const deletionFocusReturnRef = useRef<HTMLElement | null>(null);
  const [componentSaveStatus, setComponentSaveStatus] = useState<'saving' | 'saved' | 'error'>('saving');
  const [componentSaveError, setComponentSaveError] = useState<string | null>(null);
  const externalProjectConflictIdsRef = useRef(new Set<string>());

  const componentAutosave = useMemo(() => createDebouncedAutosave<FolioProject>(
    (project) => saveProject(project),
    (status, error) => {
      setComponentSaveStatus(status);
      setComponentSaveError(status === 'error'
        ? (error instanceof Error ? error.message : 'The Component Canvas buffer could not be saved.')
        : null);
    },
    450,
  ), []);

  const isHydrating = !isProjectLoaded || !componentReady;
  const ownedComponents = state.project.components;
  const editingComponent = ownedComponents.find((component) => component.id === editingComponentId) ?? null;
  const activeDocument = getActiveDocument(state.project);
  const componentDocument = getActiveDocument(componentState.project);
  const selectedComponentNodes = (Array.isArray(componentDocument?.nodes) ? componentDocument.nodes : []).filter(
    (node) => componentState.selectedNodeIds.includes(node.id),
  );

  // Hydrate Component Canvas buffer from IndexedDB
  useEffect(() => {
    let active = true;
    loadProjectById('folio-component-canvas')
      .then(async (project) => {
        if (active && project) {
          await hydrateProjectAssetsToStore(project).catch(() => {});
          if (!active) return;
          componentCommandClient.replaceProject(project, 'Restore Component Canvas buffer');
        }
      })
      .catch((error: unknown) => {
        console.warn('Folio could not read Component Canvas autosave:', error);
      })
      .finally(() => {
        if (active) setComponentReady(true);
      });
    return () => { active = false; };
  }, [componentCommandClient]);

  // Resume an interrupted component deletion only from its durable IndexedDB journal.
  useEffect(() => {
    if (!isProjectLoaded || !componentReady || componentRecoveryJournalHydratedRef.current) return;
    let active = true;
    let retryWhenProjectChanges = false;

    void loadComponentDeletionRecoveryJournal()
      .then((journal) => {
        if (!active || !journal) return;
        const project = canonicalStore.getSnapshot().editorState.project;
        if (journal.projectId !== project.metadata.id) {
          retryWhenProjectChanges = true;
          setNotice('A Component Canvas recovery belongs to another project. Switch back to the original project before continuing; no deletion or buffer cleanup was attempted.');
          return;
        }
        const original = project.components.find((item) => item.id === journal.originalComponentId);
        const recovered = journal.recoveryComponentId
          ? project.components.find((item) => item.id === journal.recoveryComponentId)
          : undefined;

        if (journal.phase === 'recovery-saved') {
          if (!original || !recovered) {
            setNotice('Folio found an incomplete component recovery record, but its original master or recovery copy is missing. The saved Component Canvas buffer and remaining project data were left untouched.');
            return;
          }
          if (original.updatedAt !== journal.originalMasterUpdatedAt) {
            void clearComponentDeletionRecoveryJournal(journal).then((cleared) => {
              if (!cleared) {
                setNotice('The original master changed after its recovery copy was saved, and another tab may have advanced the Recovery journal. Reload this project before continuing; the durable marker was preserved.');
              }
            }).catch(() => {
              setNotice('The original master changed after its recovery copy was saved. Both versions remain preserved; the recovery marker could not be cleared, so review the Component Rack before retrying.');
            });
            setNotice('The original master changed after its recovery copy was saved. Both versions remain preserved; Folio will not delete the newer master automatically.');
            return;
          }

          recoveredDeletionAfterRestartRef.current = true;
          pendingComponentDeletionRef.current = true;
          setPendingComponentDeletion(original);
          setComponentDeletionMode('recovery');
          setComponentCleanupPending(false);
          setDurableRecoveryComponentId(recovered.id);
          setComponentCanvasClosed(false);
          setComponentCanvasMinimized(false);
          setActiveEditorId('component');
          focusWindow('component-canvas');
          setInspectorVisible(true);
          setComponentDeletionDialogOpen(true);
          setNotice('Folio restored an interrupted Recovery operation. The recovery copy is already saved; the original master and local buffer are still preserved. Retry deletion or cancel to keep both.');
          return;
        }

        if (journal.recoveryComponentId && !recovered) {
          setNotice('Folio found a pending Component Canvas cleanup, but its recovery copy is missing from the project. The original local buffer was preserved and cleanup was not attempted.');
          return;
        }

        const pending: ComponentDefinition = original ?? (recovered
          ? { ...recovered, id: journal.originalComponentId, name: journal.originalComponentName }
          : {
              id: journal.originalComponentId,
              name: journal.originalComponentName,
              document: getActiveDocument(componentState.project),
              createdAt: journal.updatedAt,
              updatedAt: journal.originalMasterUpdatedAt,
            });
        recoveredDeletionAfterRestartRef.current = true;
        pendingComponentDeletionRef.current = true;
        setPendingComponentDeletion(pending);
        setComponentDeletionMode('cleanup');
        setComponentCleanupPending(true);
        setDurableRecoveryComponentId(journal.recoveryComponentId);
        setComponentCanvasClosed(false);
        setComponentCanvasMinimized(false);
        setActiveEditorId('component');
        focusWindow('component-canvas');
        setInspectorVisible(true);
        setComponentDeletionDialogOpen(true);
        setNotice('Folio restored an interrupted deletion. The master deletion is already durable, but Component Canvas cleanup still needs to be completed.');
      })
      .catch((error: unknown) => {
        if (active) {
          setNotice('Folio could not read the saved component recovery journal. The project and Component Canvas buffer were left untouched.');
          console.warn('Folio could not restore a pending component recovery:', error);
        }
      })
      .finally(() => {
        if (active && !retryWhenProjectChanges) componentRecoveryJournalHydratedRef.current = true;
      });

    return () => { active = false; };
  }, [
    isProjectLoaded,
    componentReady,
    canonicalStore,
    componentState.project,
    state.project.metadata.id,
    setComponentCanvasClosed,
    setComponentCanvasMinimized,
    setActiveEditorId,
    focusWindow,
    setInspectorVisible,
    setNotice,
  ]);

  // A second tab may have committed a newer master/recovery snapshot.
  // Stop this tab's buffer autosave until the user reloads the current project.
  useEffect(() => subscribeExternalPersistenceSync((event) => {
    if (event.projectId !== state.project.metadata.id) return;
    externalProjectConflictIdsRef.current.add(event.projectId);
    componentAutosave.cancel();
    const session = componentSyncSessionRef.current;
    if (session) componentSyncSessionRef.current = { ...session, conflicted: true };
    if (editingComponentId) {
      setComponentRecoveryStatus('conflict');
      setNotice('Another Folio tab saved newer project data. Component Canvas autosave is paused to protect the newer master and Recovery data; reload this project before continuing.');
    }
  }), [state.project.metadata.id, editingComponentId, componentAutosave, setNotice]);

  // Schedule debounced Component Canvas buffer autosave only for a fresh project snapshot.
  useEffect(() => {
    if (!componentReady || externalProjectConflictIdsRef.current.has(state.project.metadata.id)) {
      if (componentReady) setComponentSaveStatus('error');
      return;
    }
    componentAutosave.schedule(componentState.project);
    return () => componentAutosave.cancel();
  }, [componentState.project, componentReady, componentAutosave, state.project.metadata.id]);

  const getLiveMergedComponentAssets = useCallback((): AssetReference[] => {
    const latestMainAssets = canonicalStore.getSnapshot().editorState.project.assets;
    return mergeProjectAssets(latestMainAssets, componentState.project.assets);
  }, [canonicalStore, componentState.project.assets]);

  const ensureReferencedAssetsInMainProject = useCallback(
    (nodes: readonly DesignNode[], fallbackAssets: readonly AssetReference[]) => {
      if (nodes.length === 0 || fallbackAssets.length === 0) return;
      const latestMainAssets = canonicalStore.getSnapshot().editorState.project.assets;
      const mainAssetIds = new Set(latestMainAssets.map((item) => item.id));
      const fallbackById = new Map(fallbackAssets.map((item) => [item.id, item]));
      const neededIds = new Set<string>();
      for (const node of nodes) {
        if (node.type === 'image' && node.assetId) {
          neededIds.add(node.assetId);
        }
        for (const fillAssetId of collectNodeMediaFillAssetIds(node)) {
          neededIds.add(fillAssetId);
        }
      }
      for (const assetId of neededIds) {
        if (mainAssetIds.has(assetId)) continue;
        const missingAsset = fallbackById.get(assetId);
        if (missingAsset) {
          mainCommandClient.upsertAsset(
            missingAsset,
            `Register component asset "${missingAsset.name}"`,
          );
          mainAssetIds.add(assetId);
        }
      }
    },
    [canonicalStore, mainCommandClient],
  );

  const saveNodesAsComponent = (
    nodes: DesignNode[],
    sourceNodes: readonly DesignNode[] = activeDocument.nodes,
  ) => {
    if (isHydrating || nodes.length === 0) return;
    const component = buildComponentDefinitionFromNodes(
      sourceNodes,
      nodes.map((node) => node.id),
      `Component ${ownedComponents.length + 1}`,
    );
    if (!component) return;
    ensureReferencedAssetsInMainProject(component.document.nodes, componentState.project.assets);
    const includedIds = new Set(component.document.nodes.map((node) => node.id));
    const componentAnimations = extractComponentAnimationsFromClips(
      state.project.animations,
      state.project.activePageId,
      sourceNodes,
      includedIds,
    );
    const componentToCreate: ComponentDefinition = componentAnimations.length > 0
      ? { ...component, animations: componentAnimations }
      : component;
    mainCommandClient.createComponent(componentToCreate, 'Save selection as component');
    closePagesRack();
    setComponentRackOpen(true);
    setNotice(
      componentAnimations.length > 0
        ? `“${componentToCreate.name}” (with ${componentAnimations.length} animation clip${componentAnimations.length === 1 ? '' : 's'}) saved to this project’s Component Rack.`
        : `“${componentToCreate.name}” saved to this project’s Component Rack.`,
    );
  };

  const saveComponentCanvasMaster = () => {
    if (isHydrating || pendingComponentDeletionRef.current) return;
    const bufferDocument = getActiveDocument(componentState.project);

    if (editingComponent) {
      const session = componentSyncSessionRef.current;
      if (componentRecoveryStatus !== 'none' || !session || session.conflicted || session.masterStatus !== 'present') {
        setNotice('Resolve the active Component Canvas recovery state before updating this master.');
        return;
      }
      ensureReferencedAssetsInMainProject(bufferDocument.nodes, componentState.project.assets);
      const syncAction = createComponentCanvasSyncAction(
        editingComponent,
        bufferDocument,
        session,
        componentState.project.animations,
        componentState.project.stateMachines,
      );
      if (!syncAction) {
        void componentAutosave.flush(componentState.project);
        setNotice(`“${editingComponent.name}” master is up to date.`);
        return;
      }
      const syncResult = mainCommandClient.syncComponentDocument(
        {
          componentId: syncAction.componentId,
          document: syncAction.document,
          ...(syncAction.animations !== undefined ? { animations: syncAction.animations } : {}),
          ...(syncAction.stateMachines !== undefined ? { stateMachines: syncAction.stateMachines } : {}),
          updatedAt: syncAction.updatedAt,
          expectedUpdatedAt: syncAction.expectedUpdatedAt,
          expectedMasterDocument: syncAction.expectedMasterDocument,
        },
        'Update component master',
      );
      if (syncResult.status === 'applied' || syncResult.status === 'no-op') {
        const committedMaster = canonicalStore.getSnapshot().editorState.project.components
          .find((component) => component.id === editingComponent.id);
        if (committedMaster) {
          componentSyncSessionRef.current = advanceComponentCanvasSyncSession(session, committedMaster);
        }
        void componentAutosave.flush(componentState.project);
        setNotice(`Updated master “${editingComponent.name}”.`);
      } else {
        componentSyncSessionRef.current = { ...session, conflicted: true };
        setComponentRecoveryStatus('conflict');
        setNotice('The master changed before this update could be applied. Review the latest master before saving.');
      }
      return;
    }

    const sourceIds = selectedComponentNodes.length > 0
      ? selectedComponentNodes.map((node) => node.id)
      : bufferDocument.nodes.map((node) => node.id);
    const component = buildComponentDefinitionFromNodes(
      bufferDocument.nodes,
      sourceIds,
      `Component ${ownedComponents.length + 1}`,
    );
    if (!component) return;
    ensureReferencedAssetsInMainProject(component.document.nodes, componentState.project.assets);
    const includedIds = new Set(component.document.nodes.map((node) => node.id));
    const componentAnimations = extractComponentAnimationsFromClips(
      componentState.project.animations,
      undefined,
      bufferDocument.nodes,
      includedIds,
    );
    const componentToCreate: ComponentDefinition = componentAnimations.length > 0
      ? { ...component, animations: componentAnimations }
      : component;
    mainCommandClient.createComponent(componentToCreate, 'Create master component');
    const latestMainProject = canonicalStore.getSnapshot().editorState.project;
    const committedMaster = latestMainProject.components
      .find((item) => item.id === componentToCreate.id) ?? componentToCreate;
    componentSyncSessionRef.current = createComponentCanvasSyncSession(committedMaster);
    componentCommandClient.replaceProject(
      createComponentCanvasBufferProject(
        committedMaster,
        latestMainProject.designTokens,
        getLiveMergedComponentAssets(),
      ),
      'Align Component Canvas buffer with saved master',
    );
    setEditingComponentId(committedMaster.id);
    setComponentRecoveryStatus('none');
    closePagesRack();
    setComponentRackOpen(true);
    setNotice(
      componentAnimations.length > 0
        ? `Created animated master “${componentToCreate.name}” in Component Rack.`
        : `Created master “${componentToCreate.name}” in Component Rack.`,
    );
  };

  const loadMasterComponent = (
    component: ComponentDefinition,
    options?: { targetSurface?: 'design' | 'animation' },
  ) => {
    if (pendingComponentDeletionRef.current) {
      setNotice('Resolve the active component deletion recovery decision before replacing the Component Canvas buffer.');
      return;
    }
    const targetSurface = options?.targetSurface ?? 'design';
    componentSyncPauseAfterCancelRef.current = null;
    componentSyncSessionRef.current = createComponentCanvasSyncSession(component);
    setPendingComponentOpenId(null);
    setComponentRecoveryStatus('none');
    const latestMainProject = canonicalStore.getSnapshot().editorState.project;
    componentCommandClient.replaceProject(
      createComponentCanvasBufferProject(
        component,
        latestMainProject.designTokens,
        getLiveMergedComponentAssets(),
      ),
      'Load master component into Component Canvas',
    );
    setEditingComponentId(component.id);
    if (targetSurface === 'animation' && onOpenAnimationWorkspace) {
      onOpenAnimationWorkspace();
    } else {
      onCloseAnimationWorkspace?.();
      setComponentCanvasClosed(false);
      setComponentCanvasMinimized(false);
      setActiveEditorId('component');
      focusWindow('component-canvas');
    }
    setInspectorVisible(true);
    closeComponentRack();
    onCenterComponentCanvas?.(component.document.width, component.document.height);
    setNotice(
      targetSurface === 'animation'
        ? `Animating component: ${component.name}.`
        : `Editing master: ${component.name}.`,
    );
  };

  const openMasterComponent = (
    component: ComponentDefinition,
    options?: { targetSurface?: 'design' | 'animation' },
  ) => {
    if (pendingComponentDeletionRef.current) {
      setNotice('Resolve the active component deletion recovery decision before opening another master.');
      return;
    }
    const targetSurface = options?.targetSurface ?? 'design';

    // Seamless Design <-> Animation switching on the same active Component without discarding local edits.
    if (
      editingComponentId === component.id &&
      pendingComponentOpenId === null
    ) {
      if (targetSurface === 'animation' && onOpenAnimationWorkspace) {
        onOpenAnimationWorkspace();
      } else {
        onCloseAnimationWorkspace?.();
        setComponentCanvasClosed(false);
        setComponentCanvasMinimized(false);
        setActiveEditorId('component');
        focusWindow('component-canvas');
      }
      setInspectorVisible(true);
      closeComponentRack();
      onCenterComponentCanvas?.(component.document.width, component.document.height);
      return;
    }

    const session = componentSyncSessionRef.current;
    const bufferDocument = getActiveDocument(componentState.project);
    const hasActiveBuffer = editingComponentId !== null;
    const mustProtectBuffer = hasActiveBuffer && (
      !session || shouldProtectComponentCanvasBuffer(
        session,
        bufferDocument,
        componentState.project.animations,
        componentState.project.stateMachines,
      )
    );
    if (mustProtectBuffer) {
      pendingComponentTargetSurfaceRef.current = targetSurface;
      setPendingComponentOpenId(component.id);
      if (targetSurface === 'animation' && onOpenAnimationWorkspace) {
        onOpenAnimationWorkspace();
      } else {
        setComponentCanvasClosed(false);
        setComponentCanvasMinimized(false);
        setActiveEditorId('component');
        focusWindow('component-canvas');
      }
      setComponentRecoveryStatus('switch-pending');
      setNotice(
        'The current Component Canvas has local edits or a recovery conflict. Keep editing, or explicitly discard its buffer before opening another master.',
      );
      return;
    }
    loadMasterComponent(component, options);
  };

  const openComponentAnimation = (component: ComponentDefinition) => {
    openMasterComponent(component, { targetSurface: 'animation' });
  };

  const keepCurrentComponentBuffer = () => {
    setPendingComponentOpenId(null);
    const session = componentSyncSessionRef.current;
    if (!session) {
      setComponentRecoveryStatus('none');
    } else if (session.masterStatus === 'missing') {
      setComponentRecoveryStatus('missing');
    } else if (session.masterStatus === 'returned') {
      setComponentRecoveryStatus('returned');
    } else if (session.conflicted) {
      setComponentRecoveryStatus('conflict');
    } else {
      setComponentRecoveryStatus('none');
    }
  };

  const discardBufferAndOpenPendingMaster = () => {
    const pending = pendingComponentOpenId
      ? state.project.components.find((item) => item.id === pendingComponentOpenId)
      : undefined;
    if (!pending) {
      setPendingComponentOpenId(null);
      setNotice('The requested master is no longer available. The current Component Canvas buffer was kept.');
      return;
    }
    loadMasterComponent(pending, { targetSurface: pendingComponentTargetSurfaceRef.current });
  };

  const createNewMasterComponentNow = useCallback((targetSurface: 'design' | 'animation') => {
    const now = new Date().toISOString();
    const name = `Component ${ownedComponents.length + 1}`;
    const component: ComponentDefinition = {
      id: globalThis.crypto?.randomUUID?.() ?? `component-${Date.now()}`,
      name,
      document: { ...createEmptyDocument(name, 420, 280), background: '#00000000' },
      createdAt: now,
      updatedAt: now,
    };
    mainCommandClient.createComponent(component, 'Create new master component');
    const committedMaster = canonicalStore.getSnapshot().editorState.project.components
      .find((item) => item.id === component.id) ?? component;
    openMasterComponent(committedMaster, { targetSurface });
  }, [ownedComponents.length, mainCommandClient, canonicalStore, openMasterComponent]);

  const createNewMasterComponent = (options?: { targetSurface?: 'design' | 'animation' }) => {
    if (pendingComponentDeletionRef.current) {
      setNotice('Resolve the active component deletion recovery decision before creating another master component.');
      return;
    }
    const targetSurface = options?.targetSurface ?? 'design';
    if (isHydrating) {
      pendingCreateComponentTargetSurfaceRef.current = { targetSurface, projectId: state.project.metadata.id };
      setNotice('Restoring the Component Canvas workspace. Your new Component will open automatically when it is ready.');
      return;
    }
    pendingCreateComponentTargetSurfaceRef.current = null;
    createNewMasterComponentNow(targetSurface);
  };

  useEffect(() => {
    const pending = pendingCreateComponentTargetSurfaceRef.current;
    if (isHydrating || !pending) return;
    pendingCreateComponentTargetSurfaceRef.current = null;
    if (pending.projectId !== state.project.metadata.id) {
      setNotice('The queued Component creation was cancelled because the active project changed during workspace restoration.');
      return;
    }
    if (pendingComponentDeletionRef.current) {
      setNotice('The queued Component creation was cancelled because a Component recovery decision must be resolved first.');
      return;
    }
    createNewMasterComponentNow(pending.targetSurface);
  }, [isHydrating, state.project.metadata.id, createNewMasterComponentNow, setNotice]);

  const renameComponent = (componentId: string) => {
    const name = componentNameDraft.trim();
    if (!name) return;
    const current = state.project.components.find((item) => item.id === componentId);
    if (!current) {
      setNotice('This component is no longer available in the current project.');
      return;
    }
    const renameResult = mainCommandClient.renameComponent(
      {
        componentId,
        expectedMasterDocument: current.document,
        expectedUpdatedAt: current.updatedAt,
        name,
      },
      'Rename component',
    );
    if (renameResult.status === 'rejected') {
      setNotice('The component changed before the rename could be applied. Review the latest master and retry.');
      return;
    }
    setRenamingComponentId(null);
    setNotice(`Component renamed to “${name}”.`);
  };

  const duplicateComponent = (component: ComponentDefinition) => {
    const now = new Date().toISOString();
    const copy: ComponentDefinition = {
      ...component,
      id: globalThis.crypto?.randomUUID?.() ?? `component-${Date.now()}`,
      name: `${component.name} copy`,
      document: {
        ...component.document,
        id: globalThis.crypto?.randomUUID?.() ?? `document-${Date.now()}`,
        name: `${component.name} copy`,
        nodes: component.document.nodes.map((node) => ({ ...node })),
        ...(component.document.rigs ? { rigs: structuredClone(component.document.rigs) } : {}),
      },
      createdAt: now,
      updatedAt: now,
    };
    mainCommandClient.createComponent(copy, 'Duplicate component');
    setNotice(`“${component.name}” duplicated.`);
  };

  const setComponentScope = (component: ComponentDefinition, scope: ComponentScope) => {
    if (isHydrating) return;
    const previousUpdatedAt = component.updatedAt;
    const activeApp = getActiveApplication(state.project);
    const activeAppId = getActiveApplicationId(state.project);
    const result = mainCommandClient.setComponentScope(
      component.id,
      scope,
      scope === 'local' ? activeAppId : undefined,
      scope === 'local'
        ? `Scope "${component.name}" to ${activeApp.name}`
        : `Promote "${component.name}" to Global`,
    );
    if (result.status === 'applied') {
      acknowledgeMasterMetadataUpdate(component.id, previousUpdatedAt);
      setNotice(
        scope === 'local'
          ? `“${component.name}” is now Local to ${activeApp.name}.`
          : `“${component.name}” is now a Global component.`,
      );
    }
  };

  const componentDeletionTarget = (component: ComponentDefinition) => ({
    componentId: component.id,
    expectedMasterDocument: component.document,
    expectedUpdatedAt: component.updatedAt,
  });

  const clearPendingComponentDeletion = () => {
    pendingComponentDeletionRef.current = false;
    recoveredDeletionAfterRestartRef.current = false;
    setPendingComponentDeletion(null);
    setComponentDeletionDialogOpen(false);
    setComponentDeletionBusy(false);
    setComponentCleanupPending(false);
    setDurableRecoveryComponentId(null);
  };

  const keepComponentAfterStaleDeletion = (
    message: string,
    clearPersistedRecovery = false,
    recoveryComponentId: string | null = durableRecoveryComponentId,
  ) => {
    const clearRecoveryJournal = clearPersistedRecovery ||
      recoveredDeletionAfterRestartRef.current || durableRecoveryComponentId !== null;
    const recoveryIdentity = clearRecoveryJournal && pendingComponentDeletion && recoveryComponentId
      ? {
          projectId: state.project.metadata.id,
          originalComponentId: pendingComponentDeletion.id,
          originalComponentName: pendingComponentDeletion.name,
          originalMasterUpdatedAt: pendingComponentDeletion.updatedAt,
          recoveryComponentId,
        }
      : null;
    clearPendingComponentDeletion();
    if (clearRecoveryJournal && recoveryIdentity) {
      void clearComponentDeletionRecoveryJournal(recoveryIdentity).then((cleared) => {
        if (!cleared) {
          setNotice('The master and local buffer were kept, but another tab has advanced the Recovery journal. Reload this project so Folio can resume the durable step safely.');
        }
      }).catch(() => {
        setNotice('Both masters and the local buffer were kept, but Folio could not clear the recovery marker. Review the Component Rack before retrying.');
      });
    } else if (clearRecoveryJournal) {
      setNotice('The Recovery journal could not be matched to this tab. Reload the project before continuing; the durable marker was left untouched.');
    }
    const session = componentSyncSessionRef.current;
    if (session) componentSyncSessionRef.current = { ...session, conflicted: true };
    setComponentRecoveryStatus('conflict');
    setNotice(message);
  };

  const finishDeletedActiveComponent = (component: ComponentDefinition, forceAfterRestart = false) => {
    if (editingComponentId !== component.id && !forceAfterRestart) return;
    setEditingComponentId(null);
    componentSyncSessionRef.current = null;
    componentSyncPauseAfterCancelRef.current = null;
    setPendingComponentOpenId(null);
    setComponentRecoveryStatus('none');
    componentCommandClient.replaceProject(
      componentInitialProject,
      'Reset Component Canvas buffer',
    );
    setComponentCanvasClosed(true);
    setComponentCanvasMinimized(false);
    setActiveEditorId('main');
  };

  const openComponentDeletionDialog = (component: ComponentDefinition, mode: 'recovery' | 'clean' = 'recovery') => {
    pendingComponentDeletionRef.current = true;
    setPendingComponentDeletion(component);
    setComponentDeletionMode(mode);
    setComponentDeletionDialogOpen(true);
    setComponentCanvasClosed(false);
    setComponentCanvasMinimized(false);
    setActiveEditorId('component');
    focusWindow('component-canvas');
    setInspectorVisible(true);
  };

  const showComponentCleanupPending = (component: ComponentDefinition) => {
    pendingComponentDeletionRef.current = true;
    setPendingComponentDeletion(component);
    setComponentCleanupPending(true);
    setComponentDeletionMode('cleanup');
    setComponentDeletionDialogOpen(true);
    setComponentCanvasClosed(false);
    setComponentCanvasMinimized(false);
    setActiveEditorId('component');
    focusWindow('component-canvas');
    setInspectorVisible(true);
  };

  const completeDurableComponentDeletion = (component: ComponentDefinition, message: string) => {
    const forceAfterRestart = recoveredDeletionAfterRestartRef.current;
    clearPendingComponentDeletion();
    finishDeletedActiveComponent(component, forceAfterRestart);
    setNotice(message);
  };

  const deleteComponent = async (component: ComponentDefinition) => {
    if (externalProjectConflictIdsRef.current.has(state.project.metadata.id)) {
      setNotice('Another Folio tab saved newer project data. Reload this project before deleting or recovering a component.');
      return;
    }
    if (pendingComponentDeletionRef.current || componentCleanupPending) return;
    const isActiveMaster = editingComponentId === component.id;
    const trigger = document.activeElement;
    deletionFocusReturnRef.current = trigger instanceof HTMLElement ? trigger : null;
    const protection = {
      activeMaster: isActiveMaster,
      bufferDocument: isActiveMaster ? getActiveDocument(componentState.project) : null,
      session: isActiveMaster ? componentSyncSessionRef.current : null,
      recoveryPending: isActiveMaster && (
        componentRecoveryStatus !== 'none' || pendingComponentOpenId !== null
      ),
    };
    const result = requestComponentDeletion(
      canonicalStore, componentDeletionTarget(component), protection, isActiveMaster,
    );

    if (result.status === 'recovery-required') {
      openComponentDeletionDialog(component);
      return;
    }
    if (result.status === 'stale-master') {
      if (isActiveMaster) {
        const session = componentSyncSessionRef.current;
        if (session) componentSyncSessionRef.current = { ...session, conflicted: true };
        setComponentRecoveryStatus('conflict');
      }
      setNotice('The master changed before deletion could be applied. Review the latest master and retry; the Component Canvas buffer was kept.');
      return;
    }

    if (result.status === 'ready' && isActiveMaster) {
      openComponentDeletionDialog(component, 'clean');
      setComponentDeletionBusy(true);
      const bufferSaved = await componentAutosave.flush(componentState.project);
      if (!bufferSaved) {
        setComponentDeletionBusy(false);
        clearPendingComponentDeletion();
        setNotice('Component Canvas buffer could not be saved durably. The master and buffer are unchanged; retry the buffer save before deleting.');
        return;
      }
      const deletion = await deleteComponentDurably(
        canonicalStore, componentDeletionTarget(component), componentInitialProject, withProjectWriteLock,
      );
      setComponentDeletionBusy(false);
      if (deletion.status === 'deleted') {
        completeDurableComponentDeletion(component, `“${component.name}” deleted; linked instances were detached and Component Canvas cleanup is durable.`);
      } else if (deletion.status === 'cleanup-persist-failed') {
        showComponentCleanupPending(component);
        componentAutosave.schedule(componentState.project);
        setNotice('The master deletion is durable, but Component Canvas cleanup failed. Your local buffer is preserved; retry cleanup before discarding it.');
      } else {
        clearPendingComponentDeletion();
        componentAutosave.schedule(componentState.project);
        setNotice('The master deletion could not be made durable. The canonical master and Component Canvas buffer were preserved; retry is safe.');
      }
      return;
    }

    if (result.status !== 'deleted') {
      setNotice('The master could not be deleted. The Component Canvas buffer was kept; review the latest master and retry.');
      return;
    }
    setNotice(`“${component.name}” deleted; any linked instances were detached.`);
  };

  const cancelComponentDeletion = async () => {
    if (!pendingComponentDeletion || componentDeletionBusy) return;
    if (externalProjectConflictIdsRef.current.has(state.project.metadata.id)) {
      setNotice('Another Folio tab has saved newer project data. Reload this project before cancelling Recovery; its durable journal is protected.');
      return;
    }
    if (componentCleanupPending) {
      setNotice('The master deletion is already durable. Keep this recovery dialog open and retry the buffer cleanup; the protected buffer has not been discarded.');
      return;
    }

    const clearRecoveryJournal = recoveredDeletionAfterRestartRef.current || durableRecoveryComponentId !== null;
    if (clearRecoveryJournal) {
      if (!durableRecoveryComponentId) {
        setNotice('Folio could not identify the Recovery operation to cancel safely. Reload this project; the durable marker was left untouched.');
        return;
      }
      setComponentDeletionBusy(true);
      let cleared = false;
      try {
        cleared = await clearComponentDeletionRecoveryJournal({
          projectId: state.project.metadata.id,
          originalComponentId: pendingComponentDeletion.id,
          originalComponentName: pendingComponentDeletion.name,
          originalMasterUpdatedAt: pendingComponentDeletion.updatedAt,
          recoveryComponentId: durableRecoveryComponentId,
        });
      } catch {
        setComponentDeletionBusy(false);
        setNotice('Deletion was not cancelled because Folio could not verify the Recovery journal. The master and local buffer remain preserved; retry or reload safely.');
        return;
      }
      if (!cleared) {
        setComponentDeletionBusy(false);
        setNotice('Another Folio tab has already advanced this Recovery operation. Cancellation was blocked and the durable journal was preserved; reload this project.');
        return;
      }
    }

    componentSyncPauseAfterCancelRef.current = getActiveDocument(componentState.project);
    clearPendingComponentDeletion();
    setNotice('Deletion cancelled. The master, local Component Canvas buffer, and recovery session were kept.');
  };

  const saveBufferAsNewAndDelete = async () => {
    const pending = pendingComponentDeletion;
    if (!pending || componentDeletionBusy || componentCleanupPending) return;
    setComponentDeletionBusy(true);
    // Once a recovery copy is durable, the buffer is intentionally frozen in
    // IndexedDB until deletion completes. Re-flushing it here would race the
    // recovery journal and prevent a safe retry.
    if (durableRecoveryComponentId === null) {
      const bufferSaved = await componentAutosave.flush(componentState.project);
      if (!bufferSaved) {
        setComponentDeletionBusy(false);
        setNotice('Component Canvas buffer could not be saved durably. No recovery or deletion commit was attempted; retry the buffer save.');
        return;
      }
    }
    const target = componentDeletionTarget(pending);
    const bufferDocument = getActiveDocument(componentState.project);
    const protection = {
      activeMaster: editingComponentId === pending.id,
      bufferDocument,
      session: componentSyncSessionRef.current,
      recoveryPending: true,
    };
    const result = durableRecoveryComponentId
      ? await deleteComponentAfterDurableRecovery(
          canonicalStore, target, durableRecoveryComponentId, componentInitialProject, withProjectWriteLock,
        )
      : await recoverAndDeleteComponentDurably(
          canonicalStore, target, protection, bufferDocument, componentInitialProject, withProjectWriteLock,
        );
    setComponentDeletionBusy(false);

    if (result.status === 'deleted') {
      const savedName = result.recoveryComponent?.name ?? 'Recovered component';
      completeDurableComponentDeletion(pending, `“${savedName}” was saved durably and “${pending.name}” was deleted. Component Canvas cleanup is durable.`);
    } else if (result.status === 'stale-master') {
      const message = result.recoveryComponent
        ? `“${result.recoveryComponent.name}” is durably saved; the original master changed, so it and the local buffer were kept.`
        : 'The master changed before recovery could be applied. The master and local buffer were kept.';
      keepComponentAfterStaleDeletion(
        message,
        result.recoveryComponent !== undefined,
        result.recoveryComponent?.id ?? durableRecoveryComponentId,
      );
      componentAutosave.schedule(componentState.project);
    } else if (result.status === 'recovery-persist-failed') {
      componentAutosave.schedule(componentState.project);
      setNotice('Recovery-copy persistence failed. No deletion was attempted; the master and local buffer remain. Retry is safe.');
    } else if (result.status === 'deletion-persist-failed') {
      if (result.recoveryComponent) setDurableRecoveryComponentId(result.recoveryComponent.id);
      componentAutosave.cancel();
      setNotice('The recovery copy is durable, but deletion persistence failed. The master and buffer remain in memory; retry deletion without creating another recovery copy.');
    } else if (result.status === 'cleanup-persist-failed') {
      showComponentCleanupPending(pending);
      if (result.recoveryComponent) setDurableRecoveryComponentId(result.recoveryComponent.id);
      componentAutosave.cancel();
      setNotice('The recovered component and master deletion are durable, but buffer cleanup failed. The local buffer remains preserved; retry cleanup.');
    } else {
      componentAutosave.schedule(componentState.project);
      setNotice('The durable recovery operation failed. The local buffer remains protected; retry or cancel safely.');
    }
  };

  const discardBufferAndDelete = async () => {
    const pending = pendingComponentDeletion;
    if (!pending || componentDeletionBusy || componentCleanupPending) return;
    setComponentDeletionBusy(true);
    const bufferSaved = await componentAutosave.flush(componentState.project);
    if (!bufferSaved) {
      setComponentDeletionBusy(false);
      setNotice('Component Canvas buffer could not be saved durably. No deletion was attempted; retry the buffer save.');
      return;
    }
    const deletion = await deleteComponentDurably(
      canonicalStore, componentDeletionTarget(pending), componentInitialProject, withProjectWriteLock,
    );
    setComponentDeletionBusy(false);
    if (deletion.status === 'deleted') {
      completeDurableComponentDeletion(pending, `“${pending.name}” was deleted durably after discarding the protected local buffer; linked instances were detached.`);
    } else if (deletion.status === 'cleanup-persist-failed') {
      showComponentCleanupPending(pending);
      setNotice('The master deletion is durable, but buffer cleanup failed. The local buffer remains preserved; retry cleanup.');
    } else if (deletion.status === 'stale-master') {
      keepComponentAfterStaleDeletion('The master changed while the recovery choice was open. Deletion was cancelled; the local buffer was kept. Review the latest master.');
    } else {
      componentAutosave.schedule(componentState.project);
      setNotice('The master deletion could not be made durable. The original master and local buffer remain; retry or cancel safely.');
    }
  };

  const retryComponentBufferCleanup = async () => {
    const pending = pendingComponentDeletion;
    if (!pending || componentDeletionBusy || !componentCleanupPending) return;
    setComponentDeletionBusy(true);
    await componentAutosave.cancelAndWait();
    try {
      const journal = await loadComponentDeletionRecoveryJournal();
      if (
        !journal ||
        journal.phase !== 'deletion-saved' ||
        journal.projectId !== canonicalStore.getSnapshot().editorState.project.metadata.id
      ) {
        throw new Error('The durable component cleanup journal is missing or belongs to another project.');
      }
      await withProjectWriteLock((persist) => persist(componentInitialProject, undefined, {
        ...journal,
        phase: 'completed',
        updatedAt: new Date().toISOString(),
      }));
      setComponentDeletionBusy(false);
      completeDurableComponentDeletion(pending, 'Component Canvas cleanup is now durable. The recovered component and master deletion remain saved.');
    } catch {
      setComponentDeletionBusy(false);
      setNotice('Component Canvas cleanup is still failing. The local buffer remains intact; retry is safe.');
    }
  };

  const retryComponentCanvasSave = () => {
    void componentAutosave.flush(componentState.project);
  };

  const reloadRecoveredComponentMaster = () => {
    if (!editingComponentId || pendingComponentDeletionRef.current) return;
    componentSyncPauseAfterCancelRef.current = null;
    const master = state.project.components.find((component) => component.id === editingComponentId);
    if (!master) {
      setComponentRecoveryStatus('missing');
      setNotice('The canonical master is still missing. The local Component Canvas buffer remains preserved.');
      return;
    }
    const latestMainProject = canonicalStore.getSnapshot().editorState.project;
    componentSyncSessionRef.current = createComponentCanvasSyncSession(master);
    componentCommandClient.replaceProject(
      createComponentCanvasBufferProject(
        master,
        latestMainProject.designTokens,
        getLiveMergedComponentAssets(),
      ),
      'Reload recovered canonical component master',
    );
    setPendingComponentOpenId(null);
    setComponentRecoveryStatus('none');
    setNotice('The latest canonical master was reloaded. The previous local Component Canvas edits were discarded by explicit request.');
  };

  const acknowledgeMasterMetadataUpdate = useCallback(
    (componentId: string, previousUpdatedAt: string) => {
      const session = componentSyncSessionRef.current;
      if (!session || session.componentId !== componentId) return;
      const committedMaster = canonicalStore.getSnapshot().editorState.project.components
        .find((component) => component.id === componentId);
      if (!committedMaster) return;
      componentSyncSessionRef.current = acknowledgeComponentCanvasMetadataUpdate(
        session,
        previousUpdatedAt,
        committedMaster,
      );
    },
    [canonicalStore],
  );

  // Continuous reconciliation between Component Canvas buffer and canonical master
  useEffect(() => {
    if (!componentReady || !editingComponentId || pendingComponentDeletionRef.current) return;
    const editedDocument = getActiveDocument(componentState.project);
    const pausedAfterCancel = componentSyncPauseAfterCancelRef.current;
    if (pausedAfterCancel) {
      if (pausedAfterCancel === editedDocument) return;
      componentSyncPauseAfterCancelRef.current = null;
    }
    const master = state.project.components.find((component) => component.id === editingComponentId);
    if (!master) {
      const session = componentSyncSessionRef.current;
      if (session && session.masterStatus !== 'missing') {
        componentSyncSessionRef.current = markComponentCanvasMasterMissing(session);
        setComponentRecoveryStatus('missing');
        setNotice('The master is temporarily missing from Main Canvas history. The Component Canvas buffer and local edits are preserved; synchronization is paused.');
      }
      return;
    }

    let session = componentSyncSessionRef.current;
    if (!session || session.componentId !== master.id) {
      session = createComponentCanvasSyncSession(master);
      componentSyncSessionRef.current = session;
      const latestMainProject = canonicalStore.getSnapshot().editorState.project;
      componentCommandClient.replaceProject(
        createComponentCanvasBufferProject(
          master,
          latestMainProject.designTokens,
          getLiveMergedComponentAssets(),
        ),
        'Initialize Component Canvas buffer',
      );
      return;
    }

    const reconciliation = reconcileComponentCanvasSyncSession(
      session,
      master,
      editedDocument,
      componentState.project.animations,
      componentState.project.stateMachines,
    );
    if (reconciliation.status === 'orphaned-master-returned') {
      componentSyncSessionRef.current = reconciliation.session;
      setComponentRecoveryStatus('returned');
      setNotice('The master has returned, but the previous Component Canvas buffer remains untouched. Reloading it would discard local edits; use the explicit recovery action only when ready.');
      return;
    }
    if (reconciliation.status === 'orphaned') {
      componentSyncSessionRef.current = reconciliation.session;
      return;
    }
    if (reconciliation.status === 'reload-buffer') {
      componentSyncSessionRef.current = reconciliation.session;
      setComponentRecoveryStatus('none');
      const latestMainProject = canonicalStore.getSnapshot().editorState.project;
      componentCommandClient.replaceProject(
        createComponentCanvasBufferProject(
          master,
          latestMainProject.designTokens,
          getLiveMergedComponentAssets(),
        ),
        'Reload Component Canvas buffer from canonical master',
      );
      return;
    }
    if (reconciliation.status === 'conflict') {
      componentSyncSessionRef.current = reconciliation.session;
      setComponentRecoveryStatus('conflict');
      if (!session.conflicted) {
        setNotice(
          'The master changed in Main Canvas while this buffer had unsynchronized edits. ' +
          'Local edits were kept and synchronization is paused. Reopen the master to discard this buffer and load the canonical version.',
        );
      }
      return;
    }
    if (reconciliation.status === 'master-mismatch') return;

    componentSyncSessionRef.current = reconciliation.session;
    const syncAction = createComponentCanvasSyncAction(
      master,
      editedDocument,
      session,
      componentState.project.animations,
      componentState.project.stateMachines,
    );
    if (!syncAction) return;

    ensureReferencedAssetsInMainProject(editedDocument.nodes, componentState.project.assets);

    const syncResult = mainCommandClient.syncComponentDocument(
      {
        componentId: syncAction.componentId,
        document: syncAction.document,
        ...(syncAction.animations !== undefined ? { animations: syncAction.animations } : {}),
        ...(syncAction.stateMachines !== undefined ? { stateMachines: syncAction.stateMachines } : {}),
        updatedAt: syncAction.updatedAt,
        expectedUpdatedAt: syncAction.expectedUpdatedAt,
        expectedMasterDocument: syncAction.expectedMasterDocument,
      },
      'Sync Component Canvas to master',
    );
    if (syncResult.status === 'applied' || syncResult.status === 'no-op') {
      const committedMaster = canonicalStore.getSnapshot().editorState.project.components
        .find((component) => component.id === master.id);
      if (committedMaster) {
        componentSyncSessionRef.current = advanceComponentCanvasSyncSession(session, committedMaster);
      }
    } else {
      componentSyncSessionRef.current = { ...session, conflicted: true };
      setComponentRecoveryStatus('conflict');
      setNotice(
        'The component master changed before this edit could synchronize. ' +
        'Local edits were kept and synchronization is paused; reopen the master to reload the canonical version.',
      );
    }
  }, [
    componentState.project.pages,
    componentState.project.animations,
    componentState.project.stateMachines,
    componentState.project.assets,
    editingComponentId,
    componentReady,
    state.project.components,
    pendingComponentDeletion,
    canonicalStore,
    mainCommandClient,
    componentCommandClient,
    ensureReferencedAssetsInMainProject,
    getLiveMergedComponentAssets,
    setNotice,
  ]);

  // Modal focus trap for component deletion / recovery dialog
  useEffect(() => {
    if (!componentDeletionDialogOpen) return;
    const shell = appShellRef.current;
    const host = deletionModalHostRef.current;
    const dialog = deletionDialogRef.current;
    if (!shell || !host || !dialog) return;
    const restoreFocus = activateModalDialog(shell, host, dialog, deletionFocusReturnRef.current);
    const onKeyDown = (event: KeyboardEvent) => trapModalDialogKeydown(dialog, event, cancelComponentDeletion);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      restoreFocus();
    };
  }, [componentDeletionDialogOpen, pendingComponentDeletion, componentCleanupPending, componentDeletionMode, appShellRef]);

  return {
    componentReady,
    editingComponentId,
    setEditingComponentId,
    editingComponent,
    renamingComponentId,
    setRenamingComponentId,
    componentNameDraft,
    setComponentNameDraft,
    componentRecoveryStatus,
    pendingComponentOpenId,
    pendingComponentDeletion,
    componentDeletionDialogOpen,
    setComponentDeletionDialogOpen,
    componentDeletionMode,
    componentDeletionBusy,
    componentCleanupPending,
    durableRecoveryComponentId,
    deletionModalHostRef,
    deletionDialogRef,
    componentSaveStatus,
    componentSaveError,
    selectedComponentNodes,
    saveNodesAsComponent,
    saveComponentCanvasMaster,
    openMasterComponent,
    openComponentAnimation,
    keepCurrentComponentBuffer,
    discardBufferAndOpenPendingMaster,
    createNewMasterComponent,
    renameComponent,
    duplicateComponent,
    setComponentScope,
    deleteComponent,
    cancelComponentDeletion,
    saveBufferAsNewAndDelete,
    discardBufferAndDelete,
    retryComponentBufferCleanup,
    retryComponentCanvasSave,
    reloadRecoveredComponentMaster,
    acknowledgeMasterMetadataUpdate,
  };
}
