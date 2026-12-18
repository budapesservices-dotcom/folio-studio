import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { createLogicGraph, createLogicNode } from '../src/engines/prototype';

function createPointerProject() {
  const base = createInitialProject('Pointer Page Coordinates');
  const page = base.pages[0];
  const graph = createLogicGraph({
    id: 'pointer-page-coordinate-graph',
    name: 'Pointer Page Coordinate Graph',
    scope: 'page',
    targetId: page.id,
    nodes: [
      createLogicNode({
        id: 'pointer-page-coordinate-event',
        type: 'event.on-pointer-move',
        data: { targetNodeId: page.document.nodes[0]?.id ?? '' },
      }),
    ],
    connections: [],
  });
  return { project: { ...base, logicGraphs: [graph] }, page };
}

describe('Pointer page/document coordinate codegen', () => {
  it('emits safe page-local coordinate mapping in Live Preview and React export', () => {
    const { project, page } = createPointerProject();
    const preview = buildLivePreviewHtml(project, { pageId: page.id });
    expect(preview).toContain('function mapPointerToPageCoordinates');
    expect(preview).toContain('pageTargetAvailable: false');
    expect(preview).toContain('document.querySelector("[data-folio-page]")');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const reactSource = reactFiles.map((file) => file.content).join('\n');
    expect(reactSource).toContain('function mapPointerToPageCoordinates');
    expect(reactSource).toContain('pageTargetAvailable: false');
    expect(reactSource).toContain('var pageScaleX');
    expect(reactSource).toContain('var pageScaleY');
    expect(reactSource).toContain('document.querySelector("[data-folio-page]")');
  });
});
