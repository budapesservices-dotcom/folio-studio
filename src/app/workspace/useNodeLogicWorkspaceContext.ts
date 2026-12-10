import { useCallback, useEffect, useState } from 'preact/hooks';
import type { ComponentDefinition, FolioPage } from '../../core/document/types';
import type { PrototypeNodeOverride, PrototypeRuntimeSnapshot } from '../../engines/prototype/runtime';
import type { EditorTarget } from '../editorContext';
import type { NodeLogicOwnerContext } from './nodeLogicGraphHelpers';

export interface LogicRuntimeOverrideState {
  readonly scope: 'page' | 'component' | 'project';
  readonly targetId?: string;
  readonly nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly explicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
}

export interface UseNodeLogicWorkspaceContextOptions {
  readonly activeEditorId: EditorTarget;
  readonly activePageId: string;
  readonly pages: readonly FolioPage[];
  readonly components: readonly ComponentDefinition[];
  readonly editingComponent: ComponentDefinition | null;
  readonly editingComponentId: string | null;
  readonly openNodeLogicWindow: (options?: { preserveEditor?: boolean }) => void;
  readonly openMainCanvas: () => void;
  readonly openMasterComponent: (component: ComponentDefinition) => void;
  readonly setNotice: (message: string) => void;
}

/**
 * Manages Node Logic owner context synchronization, owner navigation, and
 * scoped runtime preview overrides for Main Canvas, Component Canvas, and Inspector.
 */
export function useNodeLogicWorkspaceContext({
  activeEditorId,
  activePageId,
  pages,
  components,
  editingComponent,
  editingComponentId,
  openNodeLogicWindow,
  openMainCanvas,
  openMasterComponent,
  setNotice,
}: UseNodeLogicWorkspaceContextOptions) {
  const [logicRuntimeState, setLogicRuntimeState] = useState<LogicRuntimeOverrideState | null>(null);
  const [nodeLogicOwnerContext, setNodeLogicOwnerContext] = useState<NodeLogicOwnerContext>(() => ({
    scope: 'page',
    pageId: activePageId,
  }));

  const handleLogicRuntimeSnapshotChange = useCallback(
    (
      snapshot: PrototypeRuntimeSnapshot | null,
      scope: 'page' | 'component' | 'project',
      targetId?: string,
    ) => {
      if (!snapshot || Object.keys(snapshot.nodeOverrides).length === 0) {
        setLogicRuntimeState(null);
        return;
      }
      setLogicRuntimeState({
        scope,
        targetId,
        nodeOverrides: snapshot.nodeOverrides,
        explicitNodeOverrides: snapshot.explicitNodeOverrides,
      });
    },
    [],
  );

  // Keep Node Logic owner context valid when switching pages, opening another master, or deleting components
  useEffect(() => {
    if (nodeLogicOwnerContext.scope === 'component') {
      const stillExists = components.some(
        (comp) => comp.id === nodeLogicOwnerContext.componentId,
      );
      if (!stillExists) {
        setNodeLogicOwnerContext({ scope: 'page', pageId: activePageId });
      }
      return;
    }
    if (nodeLogicOwnerContext.scope === 'page' && nodeLogicOwnerContext.pageId !== activePageId) {
      setNodeLogicOwnerContext({ scope: 'page', pageId: activePageId });
    }
  }, [nodeLogicOwnerContext, components, activePageId]);

  // When switching to another Component Master while editing component logic, keep owner context synced
  useEffect(() => {
    if (
      activeEditorId === 'component'
      && editingComponentId
      && nodeLogicOwnerContext.scope === 'component'
      && nodeLogicOwnerContext.componentId !== editingComponentId
    ) {
      setNodeLogicOwnerContext({
        scope: 'component',
        componentId: editingComponentId,
      });
    }
  }, [activeEditorId, editingComponentId, nodeLogicOwnerContext]);

  const openNodeLogicForContext = useCallback(
    (explicitOwner?: NodeLogicOwnerContext) => {
      const resolvedOwner: NodeLogicOwnerContext =
        explicitOwner
        ?? (activeEditorId === 'component' && editingComponent
          ? { scope: 'component', componentId: editingComponent.id }
          : { scope: 'page', pageId: activePageId });
      setNodeLogicOwnerContext(resolvedOwner);
      openNodeLogicWindow({ preserveEditor: resolvedOwner.scope === 'component' });
    },
    [activeEditorId, editingComponent, activePageId, openNodeLogicWindow],
  );

  const openNodeLogicOwner = useCallback(
    (owner: NodeLogicOwnerContext, switchPage: (page: FolioPage) => void) => {
      if (owner.scope === 'component') {
        const comp = components.find((c) => c.id === owner.componentId);
        if (comp) {
          openMasterComponent(comp);
          setNotice(`Opened Component Master “${comp.name}”.`);
        } else {
          setNotice('Owning component was not found.');
        }
        return;
      }
      if (owner.scope === 'page') {
        const targetPage = pages.find((p) => p.id === owner.pageId);
        if (targetPage && targetPage.id !== activePageId) {
          switchPage(targetPage);
        }
        openMainCanvas();
        if (targetPage) setNotice(`Opened Page “${targetPage.name}”.`);
        return;
      }
      openMainCanvas();
    },
    [components, pages, activePageId, openMasterComponent, openMainCanvas, setNotice],
  );

  const matchesMainRuntime = Boolean(
    logicRuntimeState &&
      (logicRuntimeState.scope === 'project' ||
        (logicRuntimeState.scope === 'page' &&
          (!logicRuntimeState.targetId || logicRuntimeState.targetId === activePageId))),
  );
  const matchesComponentRuntime = Boolean(
    logicRuntimeState &&
      logicRuntimeState.scope === 'component' &&
      editingComponent &&
      editingComponent.id === logicRuntimeState.targetId,
  );

  const mainNodeOverrides = matchesMainRuntime ? logicRuntimeState?.nodeOverrides : undefined;
  const componentNodeOverrides = matchesComponentRuntime ? logicRuntimeState?.nodeOverrides : undefined;
  const inspectorRuntimeNodeOverrides =
    activeEditorId === 'component' ? componentNodeOverrides : mainNodeOverrides;
  const inspectorRuntimeExplicitNodeOverrides =
    activeEditorId === 'component'
      ? (matchesComponentRuntime ? logicRuntimeState?.explicitNodeOverrides : undefined)
      : (matchesMainRuntime ? logicRuntimeState?.explicitNodeOverrides : undefined);

  return {
    nodeLogicOwnerContext,
    setNodeLogicOwnerContext,
    handleLogicRuntimeSnapshotChange,
    openNodeLogicForContext,
    openNodeLogicOwner,
    mainNodeOverrides,
    componentNodeOverrides,
    inspectorRuntimeNodeOverrides,
    inspectorRuntimeExplicitNodeOverrides,
  };
}
