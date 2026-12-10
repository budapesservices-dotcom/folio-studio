import { useCallback, useRef, useState } from 'preact/hooks';
import {
  createApplicationWithHomePage,
  getActiveApplication,
  getActiveApplicationId,
  getProjectApplications,
} from '../../core/document/applications';
import { createEmptyDocument, createFrameNode, createNodeForDocument, createTriangleNode } from '../../core/document/factory';
import {
  createCenteredFrameInsideParent,
  getSingleSelectedFrameParent,
} from '../../core/document/frameNesting';
import { createComponentInstance, wouldCreateComponentCycle } from '../../core/document/components';
import type { ComponentDefinition, FolioDocument, FolioPage, FolioProject } from '../../core/document/types';
import {
  buildTemplateApplyPlan,
  type TemplateApplyMode,
} from '../../core/templates/templateApply';
import type { TemplatePackageRecord } from '../../core/templates/templatePackage';
import type { CanvasToolId } from '../../engines/canvas/tools/types';
import type { EditorTarget } from '../editorContext';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { TemplateApplyActionResult } from './TemplateStudioModal';

export interface UsePageAndTemplateActionsOptions {
  project: FolioProject;
  activePageId: string;
  activeEditorId: EditorTarget;
  editingComponentId?: string | null;
  mainSelectedNodeIds: readonly string[];
  activeDocument: FolioDocument;
  focusedDocument: FolioDocument;
  isHydrating: boolean;
  mainCommandClient: MainCanvasCommandClient;
  focusedCommandClient: MainCanvasCommandClient;
  setActiveEditorId: (target: EditorTarget) => void;
  setWorkspaceTools: (updater: (current: Record<EditorTarget, CanvasToolId>) => Record<EditorTarget, CanvasToolId>) => void;
  setToolRackOpen: (rack: string | null) => void;
  setInspectorVisible: (visible: boolean) => void;
  setComponentRackOpen: (open: boolean) => void;
  openMainCanvas: () => void;
  closePagesRack: () => void;
  setNotice: (message: string) => void;
}

export function usePageAndTemplateActions({
  project,
  activePageId,
  activeEditorId,
  editingComponentId = null,
  mainSelectedNodeIds,
  activeDocument,
  focusedDocument,
  isHydrating,
  mainCommandClient,
  focusedCommandClient,
  setActiveEditorId,
  setWorkspaceTools,
  setToolRackOpen,
  setInspectorVisible,
  setComponentRackOpen,
  openMainCanvas,
  closePagesRack,
  setNotice,
}: UsePageAndTemplateActionsOptions) {
  const templateApplyOffsetRef = useRef(0);
  const [pageNameDraft, setPageNameDraft] = useState('');

  const addNode = (type: 'rect' | 'ellipse' | 'triangle' | 'text' | 'frame') => {
    if (isHydrating || !focusedDocument) return;
    const idx = focusedDocument.nodes.length;
    const stagger = (idx % 5) * 18;
    let node =
      type === 'triangle'
        ? createTriangleNode(
            Math.max(24, Math.round(focusedDocument.width / 2 - 90) + stagger),
            Math.max(24, Math.round(focusedDocument.height / 2 - 80) + stagger),
            Math.min(180, Math.max(64, Math.round(focusedDocument.width * 0.4))),
            Math.min(160, Math.max(64, Math.round(focusedDocument.height * 0.4))),
          )
        : type === 'frame'
          ? createFrameNode(
              Math.max(24, Math.round(focusedDocument.width / 2 - 160) + stagger),
              Math.max(24, Math.round(focusedDocument.height / 2 - 110) + stagger),
              Math.min(320, Math.max(80, Math.round(focusedDocument.width * 0.6))),
              Math.min(220, Math.max(80, Math.round(focusedDocument.height * 0.5))),
            )
          : createNodeForDocument(type, focusedDocument);

    // Quick Add nests a new Frame inside the single selected Frame, rather than
    // unexpectedly creating another page-level object at the artboard center.
    if (type === 'frame' && activeEditorId === 'main') {
      const parentFrame = getSingleSelectedFrameParent(
        focusedDocument.nodes,
        mainSelectedNodeIds,
      );
      if (parentFrame) {
        node =
          createCenteredFrameInsideParent(
            parentFrame,
            node.width,
            node.height,
            node.name,
          ) ?? node;
      }
    }

    focusedCommandClient.createNodes([node], `Create ${type} node`);
    setInspectorVisible(true);
  };

  const applyTemplatePackage = useCallback(
    (record: TemplatePackageRecord, mode: TemplateApplyMode = 'auto'): TemplateApplyActionResult => {
      if (isHydrating) {
        return { ok: false, error: 'Workspace is still loading.' };
      }
      try {
        const plan = buildTemplateApplyPlan(project, record, {
          mode,
          activePageId,
          activeApplicationId: project.activeApplicationId,
          selectedNodeIds: mainSelectedNodeIds,
          insertOffsetIndex: templateApplyOffsetRef.current++,
        });
        const tx = mainCommandClient.applyTemplatePlan(plan, plan.summary);
        if (tx.status !== 'applied') {
          const failed =
            tx.commandResults[tx.failedCommandIndex ?? tx.commandResults.length - 1];
          return {
            ok: false,
            error: failed?.message ?? tx.message ?? 'Unable to apply template package to workspace.',
          };
        }
        if (plan.selectNodeIds.length > 0) {
          mainCommandClient.selectNodes(plan.selectNodeIds, 'Select applied template layers');
        }
        setWorkspaceTools((current) => ({ ...current, main: 'select' }));
        setToolRackOpen(null);
        setActiveEditorId('main');
        openMainCanvas();
        setInspectorVisible(true);
        if (plan.resolvedMode === 'component-rack') {
          setComponentRackOpen(true);
        }
        const warningSuffix = plan.warnings.length > 0 ? ` (${plan.warnings[0]})` : '';
        setNotice(`${plan.summary}${warningSuffix}`);
        return {
          ok: true,
          summary: plan.summary,
          warnings: plan.warnings,
        };
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : 'Unable to apply template package to workspace.',
        };
      }
    },
    [
      activePageId,
      isHydrating,
      mainCommandClient,
      mainSelectedNodeIds,
      openMainCanvas,
      project,
      setActiveEditorId,
      setComponentRackOpen,
      setInspectorVisible,
      setNotice,
      setToolRackOpen,
      setWorkspaceTools,
    ],
  );

  const switchPage = (page: FolioPage) => {
    if (isHydrating || page.id === project.activePageId) return;
    setActiveEditorId('main');
    mainCommandClient.setActivePage(page.id, 'Switch active page');
    closePagesRack();
    setInspectorVisible(true);
    setNotice(`Switched to ${page.name}.`);
  };

  const addPage = () => {
    if (isHydrating) return;
    const name = pageNameDraft.trim();
    if (!name) return;
    const activeApp = getActiveApplication(project);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `page-${project.pages.length + 1}`;
    const routePrefix = activeApp.basePath !== '/' ? activeApp.basePath.replace(/\/+$/, '') : '';
    const route = `${routePrefix}/${slug}`;
    if (project.pages.some((page) => page.route === route)) {
      setNotice('A page with this route already exists.');
      return;
    }
    const id = globalThis.crypto?.randomUUID?.() ?? `page-${Date.now()}`;
    const document = {
      ...createEmptyDocument(name, activeDocument.width, activeDocument.height),
      background: activeDocument.background,
    };
    const nextPage: FolioPage = project.applications && project.applications.length > 0
      ? { id, name, route, applicationId: activeApp.id, document }
      : { id, name, route, document };
    mainCommandClient.createPage(nextPage, 'Create page');
    setPageNameDraft('');
    closePagesRack();
    setInspectorVisible(true);
    setNotice(`Created ${name}.`);
  };

  const addApplication = (rawName: string) => {
    if (isHydrating) return;
    const name = rawName.trim();
    if (!name) return;
    const { application, homePage } = createApplicationWithHomePage(project, name, {
      width: activeDocument.width,
      height: activeDocument.height,
      background: activeDocument.background,
    });
    const result = mainCommandClient.createApplication(application, homePage, `Create application "${application.name}"`);
    if (result.status === 'applied') {
      setActiveEditorId('main');
      openMainCanvas();
      setInspectorVisible(true);
      setNotice(`Created application “${application.name}” (${application.basePath}).`);
    }
  };

  const switchApplication = (applicationId: string) => {
    if (isHydrating) return;
    const currentActiveId = getActiveApplicationId(project);
    if (applicationId === currentActiveId) return;
    const targetApp = getProjectApplications(project).find((app) => app.id === applicationId);
    if (!targetApp) return;
    const result = mainCommandClient.setActiveApplication(applicationId, `Switch to ${targetApp.name}`);
    if (result.status === 'applied') {
      setActiveEditorId('main');
      openMainCanvas();
      setNotice(`Switched to application “${targetApp.name}”.`);
    }
  };

  const commitProjectName = (value: string) => {
    if (isHydrating) return;
    const name = value.trim();
    if (name && name !== project.metadata.name) {
      mainCommandClient.renameProject(name);
    }
  };

  const insertOwnedComponent = (component: ComponentDefinition) => {
    if (isHydrating) return;
    if (activeEditorId === 'component' && editingComponentId && editingComponentId !== component.id) {
      if (wouldCreateComponentCycle(project.components, editingComponentId, component.id)) {
        setNotice(`Cannot nest “${component.name}” here: circular component dependency detected.`);
        return;
      }
      const offset = focusedDocument.nodes.length;
      const instance = createComponentInstance(component, 24 + (offset % 4) * 20, 24 + (offset % 4) * 20);
      const result = focusedCommandClient.createNodes([instance], 'Insert nested component instance');
      if (result.status !== 'applied') return;
      setInspectorVisible(true);
      setNotice(`Nested instance of “${component.name}” added to Component Canvas.`);
      return;
    }
    const offset = project.pages.find((page) => page.id === project.activePageId)?.document.nodes.length ?? 0;
    const instance = createComponentInstance(component, 150 + (offset % 4) * 28, 130 + (offset % 4) * 28);
    const result = mainCommandClient.createNodes([instance], 'Insert component instance');
    if (result.status !== 'applied') return;
    openMainCanvas();
    setInspectorVisible(true);
    setNotice(`Linked instance of “${component.name}” added to Main Canvas.`);
  };

  return {
    pageNameDraft,
    setPageNameDraft,
    addNode,
    applyTemplatePackage,
    switchPage,
    addPage,
    addApplication,
    switchApplication,
    commitProjectName,
    insertOwnedComponent,
  };
}
