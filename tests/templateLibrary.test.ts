import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  STUDIO_TEMPLATE_CATALOG,
  splitHighlightSegments,
  tokenizeTemplateSearch,
} from '../src/core/document/templates';
import { validateProject } from '../src/core/document/validation';
import { buildTemplateApplyPlan } from '../src/core/templates/templateApply';
import {
  createTemplatePackageFromExtraction,
  extractPageTemplateContent,
} from '../src/core/templates/templateExtraction';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';

describe('Custom Template Library (Built-In Templates Removed)', () => {
  it('ships zero built-in templates in STUDIO_TEMPLATE_CATALOG', () => {
    expect(STUDIO_TEMPLATE_CATALOG).toEqual([]);
    expect(STUDIO_TEMPLATE_CATALOG.length).toBe(0);
  });

  it('preserves search tokenization and highlight segment matching for custom templates & shortcuts', () => {
    expect(tokenizeTemplateSearch('  Hero   SECTION hero ')).toEqual(['hero', 'section']);
    expect(tokenizeTemplateSearch('   ')).toEqual([]);

    expect(splitHighlightSegments('Hero Section', ['hero', 'sec'])).toEqual([
      { text: 'Hero', match: true },
      { text: ' ', match: false },
      { text: 'Sec', match: true },
      { text: 'tion', match: false },
    ]);
    expect(splitHighlightSegments('Custom Card', [])).toEqual([
      { text: 'Custom Card', match: false },
    ]);
  });

  it('authors and applies a user-created native template atomically with single-step Undo/Redo', () => {
    const sourceProject = createInitialProject('My Source Project');
    const sourcePage = getActivePage(sourceProject);
    sourcePage.document.nodes = [
      {
        ...createRectNode(0),
        name: 'Custom Banner',
      },
    ];

    const extracted = extractPageTemplateContent(sourceProject, { pageId: sourcePage.id });
    const record = createTemplatePackageFromExtraction(extracted, {
      ownerType: 'admin',
      metadata: {
        name: 'My Custom Banner Page',
        author: 'Workspace Owner',
        releaseDate: '2026-12-03',
        kind: 'page',
        description: 'User-authored reusable page template.',
      },
    });

    const targetProject = createInitialProject('Target Workspace');
    const store = createCanonicalEditorStore(createEditorState(targetProject));
    const client = createMainCanvasCommandClient(store);
    const beforePageCount = store.getSnapshot().editorState.project.pages.length;

    const plan = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'auto',
      activePageId: store.getSnapshot().editorState.project.activePageId,
    });
    const tx = client.applyTemplatePlan(plan, plan.summary);
    expect(tx.status).toBe('applied');

    const afterApply = store.getSnapshot().editorState.project;
    expect(afterApply.pages.length).toBe(beforePageCount + 1);
    expect(validateProject(afterApply).ok).toBe(true);

    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages.length).toBe(beforePageCount);

    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages.length).toBe(beforePageCount + 1);
  });
});
